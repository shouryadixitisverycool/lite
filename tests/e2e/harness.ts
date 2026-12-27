// Starts a real lite-server binary against a throwaway Postgres database.
//
// LITE_TEST_DATABASE_URL points at a Postgres role with CREATEDB, the same
// variable the Go integration tests use. Each run creates a database named
// lite_e2e_<random>, lets the OS pick a loopback port (127.0.0.1:0), and drops
// the database with FORCE on teardown.
//
// LITE_E2E_SERVER_BIN skips `go build` and uses a binary you built already.
// StackOptions.serverBin overrides both, to start on an older release.
// LITE_E2E_SERVER_LOG writes the server's stderr to that path, so CI can
// upload it when a test fails.

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, rmSync, type WriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";

const execFileAsync = promisify(execFile);

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "../..");
const serverDir = join(repoRoot, "server");

export interface Stack {
  baseUrl: string;
  /** Loopback port the server listens on, for a proxy in front of it. */
  port: number;
  /** Connection string for the throwaway database. */
  databaseUrl: string;
  /** Superuser-ish connection to the throwaway database for direct pokes. */
  db: pg.Client;
  /** Runs `lite-server admin invite` and returns the code. */
  adminInvite(): Promise<string>;
  /**
   * Stops the server, waits `downForMs` (default 0), and starts it again on
   * the same port and database. SIGTERM is a graceful deploy, SIGKILL a crash.
   * Resolves when /readyz answers again, with the time the server was down.
   */
  restart(
    signal?: "SIGTERM" | "SIGKILL",
    downForMs?: number,
  ): Promise<{ downMs: number }>;
  /** Replaces a `serverBin` server with this checkout's, like a deploy. */
  upgrade(): Promise<void>;
  stop(): Promise<void>;
}

export interface StackOptions {
  /** Extra LITE_* variables for the server process. */
  env?: Record<string, string>;
  /** Start on this binary instead of this checkout's server. */
  serverBin?: string;
}

let sharedServerBin: Promise<string> | null = null;
let sharedServerDir: string | null = null;

function cleanupSharedServerDir(): void {
  if (!sharedServerDir) return;
  const dir = sharedServerDir;
  sharedServerDir = null;
  rmSync(dir, { recursive: true, force: true });
}

async function buildServer(): Promise<string> {
  const prebuilt = process.env.LITE_E2E_SERVER_BIN;
  if (prebuilt) {
    return resolve(prebuilt);
  }
  if (!sharedServerBin) {
    sharedServerBin = (async () => {
      const dir = await mkdtemp(join(tmpdir(), "lite-e2e-bin-"));
      sharedServerDir = dir;
      process.once("exit", cleanupSharedServerDir);
      const bin = join(dir, "lite-server");
      await execFileAsync("go", ["build", "-o", bin, "./cmd/lite-server"], {
        cwd: serverDir,
        env: process.env,
      });
      return bin;
    })().catch((err) => {
      sharedServerBin = null;
      cleanupSharedServerDir();
      throw err;
    });
  }
  return sharedServerBin;
}

function databaseUrlFor(base: string, name: string): string {
  const u = new URL(base);
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") {
    throw new Error("LITE_TEST_DATABASE_URL must be a postgres:// URL");
  }
  u.pathname = `/${name}`;
  return u.toString();
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function parseListeningPort(line: string): number | null {
  if (!/\bmsg=listening\b/.test(line)) return null;
  const match = /\baddr="?[^"\s]*:(\d+)"?/.exec(line);
  if (!match?.[1]) return null;
  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
}

/**
 * Waits until `proc` logs its own `msg=listening addr=...:<port>` line on
 * stderr, so we never poll `/readyz` on another server's port and can let the
 * OS assign an ephemeral loopback port (`127.0.0.1:0`) without a freePort race.
 */
async function waitForListening(
  proc: ChildProcess,
  spawnError: () => Error | null,
  timeoutMs: number,
): Promise<number> {
  const err = spawnError();
  if (err) {
    throw new Error(`could not start lite-server: ${err.message}`);
  }
  const stderr = proc.stderr;
  if (!stderr) {
    throw new Error("lite-server stderr pipe is unavailable");
  }
  return new Promise<number>((resolvePort, rejectPort) => {
    let settled = false;
    let partial = "";
    let stderrTail = "";

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stderr.off("data", onData);
      proc.off("error", onError);
      proc.off("close", onClose);
      fn();
    };

    const inspectLine = (line: string): void => {
      const bound = parseListeningPort(line);
      if (bound !== null) {
        finish(() => resolvePort(bound));
      }
    };

    const onData = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      stderrTail = (stderrTail + text).slice(-4096);
      partial += text;
      const lines = partial.split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        inspectLine(line);
        if (settled) return;
      }
    };

    const onError = (spawnErr: Error): void => {
      finish(() =>
        rejectPort(
          new Error(`could not start lite-server: ${spawnErr.message}`),
        ),
      );
    };

    // `close` fires after both process exit and stdio stream drain, so
    // `stderrTail` includes the final lines printed right before exit.
    const onClose = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ): void => {
      if (partial.length > 0) inspectLine(partial);
      const tail = stderrTail.trim();
      finish(() =>
        rejectPort(
          new Error(
            `lite-server exited before listening (code ${code}, signal ${signal})${tail ? `\n${tail}` : ""}`,
          ),
        ),
      );
    };

    const timer = setTimeout(() => {
      const tail = stderrTail.trim();
      finish(() =>
        rejectPort(
          new Error(
            `lite-server did not log listening after ${timeoutMs}ms${tail ? `\n${tail}` : ""}`,
          ),
        ),
      );
    }, timeoutMs);

    stderr.on("data", onData);
    proc.on("error", onError);
    proc.on("close", onClose);
  });
}

async function waitForReady(
  baseUrl: string,
  child: ChildProcess,
  spawnError: () => Error | null,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    const err = spawnError();
    if (err) {
      throw new Error(`could not start lite-server: ${err.message}`);
    }
    if (hasExited(child)) {
      throw new Error(
        `lite-server exited early (code ${child.exitCode}, signal ${child.signalCode})`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      if (res.status === 200) {
        return;
      }
      lastError = `readyz ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`lite-server not ready after ${timeoutMs}ms: ${lastError}`);
}

async function killChild(
  proc: ChildProcess,
  signal: "SIGTERM" | "SIGKILL",
): Promise<void> {
  if (proc.pid === undefined || hasExited(proc)) return;
  const exited = new Promise<void>((r) => {
    proc.once("exit", () => r());
    // The exit may have happened between the check and the listener.
    if (hasExited(proc)) r();
  });
  proc.kill(signal);
  const timer = setTimeout(() => proc.kill("SIGKILL"), 10_000);
  await exited;
  clearTimeout(timer);
}

export async function startStack(
  baseDatabaseUrl: string,
  options: StackOptions = {},
): Promise<Stack> {
  const workDir = await mkdtemp(join(tmpdir(), "lite-e2e-"));
  const dbName = `lite_e2e_${randomBytes(6).toString("hex")}`;
  const databaseUrl = databaseUrlFor(baseDatabaseUrl, dbName);

  const admin = new pg.Client({ connectionString: baseDatabaseUrl });
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
  } catch (error) {
    await rm(workDir, { recursive: true, force: true });
    throw error;
  } finally {
    await admin.end().catch(() => {});
  }

  let child: ChildProcess | null = null;
  let db: pg.Client | null = null;
  let log: WriteStream | null = null;

  let stopping: Promise<void> | null = null;
  // Ctrl-C or a CI cancel would otherwise skip teardown and leave the
  // database behind. Clean up, then exit with the usual signal status.
  const onSignal = (signal: NodeJS.Signals): void => {
    void stop().finally(() => process.exit(signal === "SIGINT" ? 130 : 143));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  // Safe to call more than once: a signal can arrive during after().
  const stop = (): Promise<void> => {
    stopping ??= teardown();
    return stopping;
  };

  const teardown = async (): Promise<void> => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (db) {
      await db.end().catch(() => {});
      db = null;
    }
    if (child) {
      await killChild(child, "SIGTERM");
    }
    child = null;
    if (log) {
      const stream = log;
      if (!stream.destroyed) {
        await new Promise<void>((r) => stream.end(() => r()));
      }
      log = null;
    }
    const cleanup = new pg.Client({ connectionString: baseDatabaseUrl });
    try {
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    } finally {
      await cleanup.end().catch(() => {});
      await rm(workDir, { recursive: true, force: true });
    }
  };

  try {
    let bin = options.serverBin
      ? resolve(options.serverBin)
      : await buildServer();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LITE_HTTP_ADDR: "127.0.0.1:0",
      LITE_DATABASE_URL: databaseUrl,
      LITE_LOG_FORMAT: "text",
      LITE_LOG_LEVEL: "info",
      LITE_SHUTDOWN_TIMEOUT: "5s",
      ...options.env,
    };
    delete env.LITE_ADMIN_ADDR;
    delete env.LITE_PUBLIC_URL;
    delete env.LITE_TRUSTED_PROXIES;

    const logPath =
      process.env.LITE_E2E_SERVER_LOG ?? join(workDir, "server.log");
    const stream = createWriteStream(logPath, { flags: "a" });
    log = stream;
    // Opening fails asynchronously (missing directory, no permission). Wait
    // for it here so the error lands in this try and stop() still runs.
    await new Promise<void>((resolveOpen, rejectOpen) => {
      stream.once("open", () => resolveOpen());
      stream.once("error", (err) =>
        rejectOpen(
          new Error(`cannot write server log ${logPath}: ${err.message}`),
        ),
      );
    });
    // A later write error shouldn't crash the run; the log is best effort.
    stream.on("error", () => {});
    const sink = stream;
    const launch = async (): Promise<number> => {
      const proc = spawn(bin, [], { env, stdio: ["ignore", "pipe", "pipe"] });
      let spawnErr: Error | null = null;
      // Without a listener, a bad binary path crashes Node and skips stop().
      proc.on("error", (err) => {
        spawnErr = err;
      });
      child = proc;
      proc.stdout?.pipe(sink, { end: false });
      proc.stderr?.pipe(sink, { end: false });
      const started = Date.now();
      const boundPort = await waitForListening(proc, () => spawnErr, 30_000);
      const remaining = Math.max(1_000, 30_000 - (Date.now() - started));
      await waitForReady(
        `http://127.0.0.1:${boundPort}`,
        proc,
        () => spawnErr,
        remaining,
      );
      return boundPort;
    };
    const port = await launch();
    const baseUrl = `http://127.0.0.1:${port}`;
    // Pin the bound port so restart() and upgrade() keep the same baseUrl.
    env.LITE_HTTP_ADDR = `127.0.0.1:${port}`;

    const conn = new pg.Client({ connectionString: databaseUrl });
    await conn.connect();
    db = conn;

    const restart = async (
      signal: "SIGTERM" | "SIGKILL" = "SIGTERM",
      downForMs = 0,
    ): Promise<{ downMs: number }> => {
      const started = performance.now();
      if (child) await killChild(child, signal);
      if (downForMs > 0) {
        await new Promise((r) => setTimeout(r, downForMs));
      }
      await launch();
      return { downMs: performance.now() - started };
    };

    return {
      baseUrl,
      port,
      restart,
      async upgrade() {
        bin = await buildServer();
        await restart();
      },
      databaseUrl,
      db: conn,
      async adminInvite() {
        const { stdout } = await execFileAsync(bin, ["admin", "invite"], {
          env,
        });
        const code = stdout.split("\n")[0]?.trim();
        if (!code) {
          throw new Error(`admin invite printed nothing: ${stdout}`);
        }
        return code;
      },
      stop,
    };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
}
