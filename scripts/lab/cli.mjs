#!/usr/bin/env node
// `pnpm lab <command>`. See scripts/lab/README.md.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { loadBoard } from "../review-board/store.mjs";
import { BOARD, HOME, LABS, ROOT, readExperiments, readLabs } from "./labs.mjs";
import { resolveNote } from "./notes.mjs";
import { takeSheet } from "./sheet.mjs";

const HELP = `pnpm lab up      Start this checkout's lab as a service and print its link
pnpm lab down    Stop it and take its link away
pnpm lab links   Every running lab

pnpm lab notes [--exp home] [--all] [--json]   Open notes, likes and picks, with screenshots and links
pnpm lab resolve <id> "what you changed"      Answer a note. The user sees the reply and checks it
pnpm lab sheet <experiment> [--out folder]     Screenshot every version in every case`;

const run = (cmd, args, options) =>
  execFileSync(cmd, args, { encoding: "utf8", ...options });
const fail = (words) => {
  console.error(words);
  process.exit(1);
};
const mine = () => readLabs().find((lab) => lab.dir === ROOT);
const unitOf = (name) => `lite-lab-${name}.service`;
const UNITS = join(homedir(), ".config/systemd/user");

const tailscale = (...args) => run("tailscale", args);
/** Changing what the tailnet can reach may need root. */
function serve(...args) {
  const plain = spawnSync("tailscale", ["serve", ...args], {
    encoding: "utf8",
    timeout: 15_000,
  });
  if (plain.status === 0) return;
  run("sudo", ["-n", "tailscale", "serve", ...args], { timeout: 15_000 });
}
const served = () => JSON.parse(tailscale("serve", "status", "--json") || "{}");
const portOf = (host) => Number(host.split(":").pop());

const isFree = (port) =>
  new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });

async function pickPort() {
  const taken = new Set([
    ...readLabs().map((lab) => lab.port),
    ...Object.keys(served().TCP ?? {}).map(Number),
  ]);
  for (let port = 8440; port < 8460; port++)
    if (!taken.has(port) && (await isFree(port))) return port;
  return fail(
    "Ports 8440 to 8459 are all in use. Stop a lab with `pnpm lab down`.",
  );
}

function install() {
  if (!existsSync(join(ROOT, "node_modules")))
    run("pnpm", ["install", "--frozen-lockfile"], {
      cwd: ROOT,
      stdio: "inherit",
    });
  const demo = join(ROOT, "tests/demo");
  if (!existsSync(join(demo, "node_modules")))
    run("pnpm", ["install", "--ignore-workspace", "--frozen-lockfile"], {
      cwd: demo,
      stdio: "inherit",
    });
  // Notes and sheets take their pictures with it. This does nothing when it's there.
  run("pnpm", ["exec", "playwright", "install", "--only-shell", "chromium"], {
    cwd: demo,
    stdio: "inherit",
  });
}

/** Without it, systemd stops a user's services at logout and doesn't start them after a reboot. */
function checkLinger() {
  const { stdout } = spawnSync(
    "loginctl",
    ["show-user", userInfo().username, "-p", "Linger"],
    { encoding: "utf8" },
  );
  if (!stdout?.includes("Linger=yes"))
    console.error(
      "The lab stops when you log out. To keep it up: sudo loginctl enable-linger $USER",
    );
}

async function up() {
  checkLinger();
  install();
  let lab = mine();
  if (!lab) {
    const branch = run("git", ["branch", "--show-current"], {
      cwd: ROOT,
    }).trim();
    const slug = (branch || "detached")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 40);
    let name = slug;
    for (let n = 2; readLabs().some((other) => other.name === name); n++)
      name = `${slug}-${n}`;
    const port = await pickPort();
    const host = JSON.parse(tailscale("status", "--json")).Self.DNSName.replace(
      /\.$/,
      "",
    );
    lab = { name, dir: ROOT, port, url: `https://${host}:${port}` };
  }
  const { name, port, url } = lab;

  mkdirSync(UNITS, { recursive: true });
  writeFileSync(
    join(UNITS, unitOf(name)),
    `[Unit]
Description=lite UI lab for ${name}
ConditionPathExists=${ROOT}/scripts/lab/server.mjs

[Service]
WorkingDirectory=${ROOT}
Environment=PATH=${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin
ExecStart=${process.execPath} --disable-warning=MODULE_TYPELESS_PACKAGE_JSON ${ROOT}/scripts/lab/server.mjs --port ${port} --name ${name}
Restart=always
RestartSec=3
MemoryMax=4G

[Install]
WantedBy=default.target
`,
  );
  writeFileSync(
    join(LABS, `${name}.json`),
    `${JSON.stringify(lab, null, 2)}\n`,
  );
  run("systemctl", ["--user", "daemon-reload"]);
  run("systemctl", ["--user", "enable", unitOf(name)], { stdio: "ignore" });
  run("systemctl", ["--user", "restart", unitOf(name)]);

  // The lab has no password, so only the tailnet may reach it. `serve` stays inside it. Funnel would not.
  serve("--bg", `--https=${port}`, `http://127.0.0.1:${port}`);
  const open = Object.entries(served().AllowFunnel ?? {}).some(
    ([host, on]) => on && portOf(host) === port,
  );
  if (open) {
    serve(`--https=${port}`, "off");
    fail(
      `Funnel is on for port ${port}, which would put the lab on the internet. I took the link away.`,
    );
  }

  for (let i = 0; i < 60; i++) {
    const ready = await fetch(`http://127.0.0.1:${port}/?exp=`).then(
      (r) => r.ok,
      () => false,
    );
    if (ready) return console.log(`${url}/lab/`);
    await new Promise((r) => setTimeout(r, 500));
  }
  return fail(
    `The lab didn't answer. Look at: journalctl --user -u ${unitOf(name)}`,
  );
}

function down() {
  const lab = mine() ?? fail("This checkout has no lab running.");
  spawnSync("systemctl", ["--user", "disable", "--now", unitOf(lab.name)], {
    stdio: "ignore",
  });
  rmSync(join(UNITS, unitOf(lab.name)), { force: true });
  run("systemctl", ["--user", "daemon-reload"]);
  if (served().TCP?.[lab.port]) serve(`--https=${lab.port}`, "off");
  rmSync(join(LABS, `${lab.name}.json`), { force: true });
  console.log(`Stopped ${lab.name}. Its notes are kept.`);
}

function links() {
  for (const { name, url, dir } of readLabs())
    console.log(`${name}\n  ${url}/lab/\n  ${dir}`);
}

function notes(...rest) {
  const { values } = parseArgs({
    args: rest,
    options: {
      exp: { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const labs = readLabs();
  const cards = loadBoard(BOARD)
    .cards.filter((c) => c.lab && (!values.exp || c.lab.exp === values.exp))
    // A like or a pick counts for as long as it stands. A note is open until someone resolves it.
    .filter(
      (c) =>
        values.all ||
        (c.marks.length ? !c.marks[0].resolved : c.pick || c.status !== "new"),
    )
    .map((c) => {
      const from = labs.find((lab) => lab.name === c.lab.worktree) ?? mine();
      const [mark] = c.marks;
      return {
        id: c.id,
        experiment: c.lab.exp,
        version: c.lab.v,
        ...(mark
          ? {
              text: mark.text,
              spot: { x: mark.x, y: mark.y },
              state: !mark.resolved
                ? "open"
                : mark.checked
                  ? "checked"
                  : "waiting for the user's check",
              reply: mark.reply,
            }
          : {
              verdict:
                { approved: "like", rejected: "dislike" }[c.status] ?? null,
              pick: Boolean(c.pick),
            }),
        near: c.lab.near,
        screen: c.lab.path,
        switches: c.lab.state,
        worktree: c.lab.worktree,
        screenshot: c.asset && join(HOME, c.asset),
        link: `${from?.url ?? ""}${c.lab.link}`,
        createdAt: c.createdAt,
      };
    });
  if (values.json) return console.log(JSON.stringify(cards, null, 2));
  if (!cards.length) return console.log("No open notes.");
  for (const c of cards) {
    const where = `${c.experiment} ${c.version}`;
    if (c.text) {
      console.log(
        `\n${c.id}  ${where}  ${c.state}\n  ${c.text.replaceAll("\n", "\n  ")}`,
      );
      const { label, components } = c.near;
      console.log(
        `  At: ${[label && `"${label}"`, components.join(" < ")].filter(Boolean).join(", ")}`,
      );
    } else
      console.log(
        `\n${where}  ${[c.verdict, c.pick && "picked"].filter(Boolean).join(", ") || "no verdict"}`,
      );
    if (c.reply) console.log(`  Reply: ${c.reply}`);
    console.log(`  Screenshot: ${c.screenshot ?? "none"}\n  Link: ${c.link}`);
  }
}

function resolve(id, ...words) {
  const reply = words.join(" ").trim();
  if (!id || !reply) fail('Usage: pnpm lab resolve <id> "what you changed"');
  const { lab } = resolveNote(id, reply);
  console.log(
    `Resolved. ${lab.exp} ${lab.v} now shows your reply for the user to check.`,
  );
}

async function sheet(...rest) {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: { out: { type: "string" } },
  });
  const { port } = mine() ?? fail("Run `pnpm lab up` first.");
  const all = await readExperiments(ROOT);
  const experiment = all.find((e) => e.id === positionals[0]);
  if (!experiment)
    fail(`Name an experiment: ${all.map((e) => e.id).join(", ")}`);
  const out =
    values.out ?? mkdtempSync(join(tmpdir(), `lite-lab-${experiment.id}-`));
  const { count, problems, sheets } = await takeSheet({
    experiment,
    port,
    out,
  });
  for (const problem of problems) console.error(`PROBLEM ${problem}`);
  console.log(
    `${count} screenshots, ${problems.length} problems\n${sheets.join("\n")}`,
  );
  if (problems.length) process.exitCode = 1;
}

const [command, ...args] = process.argv.slice(2);
const commands = { up, down, links, notes, resolve, sheet };
if (!commands[command]) fail(HELP);
try {
  await commands[command](...args);
} catch (e) {
  fail(e.message);
}
