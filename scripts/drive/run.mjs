#!/usr/bin/env node
// Deterministic Playwright driver for lite's web preview / browser demo.
// Plays a JSON script of user actions, verifies visual & runtime cleanliness,
// captures PNGs + contact sheets + MP4/GIF clips, and prints:
//   SUMMARY shots=<n> clips=<m> reports=<k> CLEAN|PROBLEMS
//
// Usage:
//   node scripts/drive/run.mjs --script scripts/drive/scripts/visual-matrix.json --out /tmp/lite-drive
//   node scripts/drive/run.mjs --script <file> --out <dir> [--url http://localhost:8081] [--headless false]

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const MOBILE = join(ROOT, "apps/mobile");
const DIST = join(MOBILE, "dist/demo");
const CONTACT_SHEET_PY = join(ROOT, "scripts/drive/contact_sheet.py");

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

function parseArgs(argv) {
  const args = { headless: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--script") args.script = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--url") args.url = argv[++i];
    else if (a === "--headless") args.headless = argv[++i] !== "false";
    else if (a === "--hide-demo-bar") args.hideDemoBar = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

function loadPlaywright() {
  const candidates = [
    join(ROOT, "tests/demo/package.json"),
    join(ROOT, "package.json"),
  ];
  for (const pkg of candidates) {
    if (!existsSync(pkg)) continue;
    try {
      const req = createRequire(pkg);
      return req("playwright");
    } catch {
      // try next
    }
  }
  throw new Error(
    "Playwright not found. Install it in tests/demo with: (cd tests/demo && pnpm install --ignore-workspace)",
  );
}

function startDemoServer() {
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error(
      `Built demo not found at ${DIST}. Build it first with: pnpm --filter @lite/mobile demo`,
    );
  }
  const { basePath = "" } = JSON.parse(
    readFileSync(join(MOBILE, "demo.config.json"), "utf8"),
  );
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = decodeURIComponent(pathname);
    let file = join(DIST, normalize(path.slice(basePath.length)));
    if (path === `${basePath}/` || path === basePath) {
      file = join(DIST, "index.html");
    }
    const found =
      path.startsWith(basePath) &&
      !path.includes("/.") &&
      existsSync(file) &&
      statSync(file).isFile();
    if (
      !found &&
      path === "/favicon.ico" &&
      existsSync(join(DIST, "favicon.ico"))
    ) {
      res.writeHead(200, { "content-type": "image/x-icon" });
      res.end(readFileSync(join(DIST, "favicon.ico")));
      return;
    }
    const isSpaRoute =
      !found &&
      path.startsWith(basePath) &&
      !path.includes("/.") &&
      extname(path) === "";
    if (!found) file = join(DIST, isSpaRoute ? "index.html" : "404.html");
    res.writeHead(found || isSpaRoute ? 200 : 404, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
    });
    res.end(readFileSync(file));
  });

  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolvePromise({
        server,
        origin: `http://127.0.0.1:${addr.port}`,
        basePath,
      });
    });
  });
}

function withQueryParams(rawPath, defaults) {
  const url = new URL(rawPath, "http://lite.local");
  if (defaults.now && !url.searchParams.has("now")) {
    url.searchParams.set("now", String(defaults.now));
  }
  if (defaults.seed && !url.searchParams.has("seed")) {
    url.searchParams.set("seed", String(defaults.seed));
  }
  if (defaults.preview && !url.searchParams.has("preview")) {
    url.searchParams.set("preview", String(defaults.preview));
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

function appearancePayload(theme, scheme) {
  const mode = scheme === "dark" || scheme === "light" ? scheme : "light";
  const id = theme ?? "lite";
  return JSON.stringify({ mode, light: id, dark: id });
}

async function applyDemoBarHide(page, hide) {
  if (!hide) return;
  await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll('a, [role="link"]'));
    const cta = links.find((a) => a.textContent?.trim() === "Get the app");
    if (!cta) return;
    let node = cta.parentElement;
    while (node?.parentElement) {
      const text = node.textContent ?? "";
      const rect = node.getBoundingClientRect();
      if (text.includes("Demo") && rect.height > 20 && rect.height < 80) {
        node.style.display = "none";
        return;
      }
      if (node.parentElement === document.body) break;
      node = node.parentElement;
    }
  });
}

async function waitAppReady(page, hideDemoBar) {
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForFunction(
    () => (document.body?.textContent?.trim().length ?? 0) > 10,
    { timeout: 15_000 },
  );
  await applyDemoBarHide(page, hideDemoBar);
  await page.waitForTimeout(450);
}

async function executeAction(ctx, step) {
  const {
    page,
    origin,
    basePath,
    defaults,
    hideDemoBar,
    outDir,
    shots,
    clips,
  } = ctx;
  const op = step.op;

  if (op === "goto") {
    const path = withQueryParams(step.path ?? "/", defaults);
    await page.goto(`${origin}${basePath}${path}`, {
      waitUntil: "domcontentloaded",
      timeout: step.timeoutMs ?? 45_000,
    });
    await waitAppReady(page, hideDemoBar);
    return;
  }

  if (op === "waitReady") {
    await waitAppReady(page, hideDemoBar);
    return;
  }

  if (op === "wait") {
    await page.waitForTimeout(step.ms ?? 300);
    return;
  }

  if (op === "waitText") {
    const loc = page.getByText(step.text, { exact: Boolean(step.exact) });
    await loc.first().waitFor({ timeout: step.timeoutMs ?? 15_000 });
    return;
  }

  if (op === "waitStill") {
    const interval = step.intervalMs ?? 200;
    const maxWait = step.timeoutMs ?? 4000;
    const deadline = Date.now() + maxWait;
    let prev = await page.screenshot();
    while (Date.now() < deadline) {
      await page.waitForTimeout(interval);
      const next = await page.screenshot();
      if (prev.equals(next)) return;
      prev = next;
    }
    return;
  }

  if (op === "setTheme") {
    const payload = appearancePayload(step.theme, step.scheme);
    await page.evaluate((value) => {
      window.localStorage.setItem("lite:appearance", value);
    }, payload);
    if (step.reload !== false) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitAppReady(page, hideDemoBar);
    }
    return;
  }

  if (op === "tapText") {
    const loc = page
      .getByText(step.text, { exact: Boolean(step.exact) })
      .nth(step.index ?? 0);
    await loc.waitFor({ state: "visible", timeout: step.timeoutMs ?? 15_000 });
    await loc.click();
    if (step.waitMs) await page.waitForTimeout(step.waitMs);
    return;
  }

  if (op === "tapLabel") {
    const loc = step.role
      ? page.getByRole(step.role, { name: step.label }).nth(step.index ?? 0)
      : page.getByLabel(step.label).nth(step.index ?? 0);
    await loc.waitFor({ state: "visible", timeout: step.timeoutMs ?? 15_000 });
    await loc.click();
    if (step.waitMs) await page.waitForTimeout(step.waitMs);
    return;
  }

  if (op === "tapPoint") {
    await page.mouse.click(step.x, step.y);
    if (step.waitMs) await page.waitForTimeout(step.waitMs);
    return;
  }

  if (op === "tapCanvas") {
    const box = await page
      .locator("canvas")
      .nth(step.index ?? 0)
      .boundingBox();
    if (!box) throw new Error("tapCanvas: no visible canvas found");
    const x = box.x + box.width * (step.rx ?? 0.5);
    const y = box.y + box.height * (step.ry ?? 0.5);
    await page.mouse.click(x, y);
    if (step.waitMs) await page.waitForTimeout(step.waitMs);
    return;
  }

  if (op === "dragCanvas") {
    const box = await page
      .locator("canvas")
      .nth(step.index ?? 0)
      .boundingBox();
    if (!box) throw new Error("dragCanvas: no visible canvas found");
    const [fx, fy] = step.from ?? [0.3, 0.5];
    const [tx, ty] = step.to ?? [0.7, 0.5];
    const sx = box.x + box.width * fx;
    const sy = box.y + box.height * fy;
    const ex = box.x + box.width * tx;
    const ey = box.y + box.height * ty;
    const steps = step.steps ?? 20;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(ex, ey, { steps });
    await page.mouse.up();
    if (step.waitMs) await page.waitForTimeout(step.waitMs);
    return;
  }

  if (op === "scroll") {
    await page.mouse.wheel(step.dx ?? 0, step.dy ?? 300);
    await page.waitForTimeout(step.waitMs ?? 250);
    return;
  }

  if (op === "assertText") {
    const count = await page
      .getByText(step.text, { exact: Boolean(step.exact) })
      .count();
    if (step.absent) {
      if (count > 0) {
        throw new Error(
          `assertText failed: "${step.text}" was unexpectedly present`,
        );
      }
    } else if (count === 0) {
      throw new Error(`assertText failed: "${step.text}" not found on screen`);
    }
    return;
  }

  if (op === "assertNoOverflow") {
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    if (overflow.scrollWidth > overflow.innerWidth + 1) {
      throw new Error(
        `assertNoOverflow failed: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
      );
    }
    return;
  }

  if (op === "shot") {
    await applyDemoBarHide(page, hideDemoBar);
    const shotsDir = join(outDir, "shots");
    mkdirSync(shotsDir, { recursive: true });
    const file = join(shotsDir, `${step.name}.png`);
    if (step.selector) {
      await page
        .locator(step.selector)
        .first()
        .screenshot({ path: file, timeout: 30_000 });
    } else if (step.fullPage) {
      await page.screenshot({ path: file, fullPage: true, timeout: 30_000 });
    } else {
      const cdp = await page.context().newCDPSession(page);
      try {
        const params = { format: "png" };
        if (step.clip) params.clip = { ...step.clip, scale: 1 };
        const { data } = await cdp.send("Page.captureScreenshot", params);
        writeFileSync(file, Buffer.from(data, "base64"));
      } finally {
        await cdp.detach();
      }
    }
    shots.push({ name: step.name, path: file });
    console.log(`SHOT ${step.name} -> ${file}`);
    return;
  }

  if (op === "captureClip") {
    await applyDemoBarHide(page, hideDemoBar);
    const clipsDir = join(outDir, "clips");
    const framesDir = join(clipsDir, `${step.name}_frames`);
    mkdirSync(framesDir, { recursive: true });
    const fps = step.fps ?? 24;
    const durationMs = step.durationMs ?? 2400;
    const format = step.format === "png" ? "png" : "jpeg";
    const ext = format === "png" ? "png" : "jpg";
    const cdp = await page.context().newCDPSession(page);
    const frameInterval = 1000 / fps;
    let index = 0;

    const snapFrame = async () => {
      const { data } = await cdp.send("Page.captureScreenshot", {
        format,
        ...(format === "jpeg" ? { quality: 94 } : {}),
        fromSurface: true,
      });
      const frameFile = join(
        framesDir,
        `frame_${String(index++).padStart(4, "0")}.${ext}`,
      );
      writeFileSync(frameFile, Buffer.from(data, "base64"));
    };

    const startWall = performance.now();
    if (step.stepped) {
      // Deterministic frame-by-frame capture: smooth even on software WebGL.
      await snapFrame();
      for (const sub of step.actions ?? []) {
        if (sub.op === "dragCanvas") {
          const box = await page
            .locator("canvas")
            .nth(sub.index ?? 0)
            .boundingBox();
          if (!box) throw new Error("dragCanvas: no visible canvas found");
          const [fx, fy] = sub.from ?? [0.3, 0.5];
          const [tx, ty] = sub.to ?? [0.7, 0.5];
          const sx = box.x + box.width * fx;
          const sy = box.y + box.height * fy;
          const ex = box.x + box.width * tx;
          const ey = box.y + box.height * ty;
          const steps = sub.steps ?? 20;
          await page.mouse.move(sx, sy);
          await page.mouse.down();
          for (let s = 1; s <= steps; s++) {
            const u = s / steps;
            await page.mouse.move(sx + (ex - sx) * u, sy + (ey - sy) * u);
            await page.waitForTimeout(sub.stepMs ?? 16);
            await snapFrame();
          }
          await page.mouse.up();
          if (sub.waitMs) {
            const holdFrames = Math.max(
              1,
              Math.round((sub.waitMs / 1000) * fps),
            );
            for (let h = 0; h < holdFrames; h++) {
              await page.waitForTimeout(16);
              await snapFrame();
            }
          }
        } else if (sub.op === "hold") {
          const count = Math.max(1, Math.round(((sub.ms ?? 300) / 1000) * fps));
          for (let h = 0; h < count; h++) {
            await page.waitForTimeout(sub.stepMs ?? 16);
            await snapFrame();
          }
        } else {
          await executeAction(ctx, sub);
          await snapFrame();
        }
      }
    } else {
      let running = true;
      const captureLoop = (async () => {
        const start = performance.now();
        while (running && performance.now() - start < durationMs + 50) {
          const t0 = performance.now();
          await snapFrame();
          const elapsed = performance.now() - t0;
          const sleep = frameInterval - elapsed;
          if (sleep > 4) {
            await new Promise((r) => setTimeout(r, sleep));
          }
        }
      })();

      const actionLoop = (async () => {
        for (const sub of step.actions ?? []) {
          await executeAction(ctx, sub);
        }
      })();

      await Promise.all([
        actionLoop.then(async () => {
          if (step.tailMs) await page.waitForTimeout(step.tailMs);
          if (step.holdFullDuration === false) running = false;
        }),
        captureLoop,
      ]);
    }
    await cdp.detach();

    const elapsedSec = Math.max(0.25, (performance.now() - startWall) / 1000);
    const encodeFps =
      step.stepped || step.fixedFps
        ? fps
        : Math.max(1, Math.min(fps, Math.round(index / elapsedSec)));
    const mp4Path = join(clipsDir, `${step.name}.mp4`);
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-framerate",
        String(encodeFps),
        "-i",
        join(framesDir, `frame_%04d.${ext}`),
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv,format=yuv420p",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-color_range",
        "tv",
        "-crf",
        "18",
        "-movflags",
        "+faststart",
        mp4Path,
      ],
      { stdio: "inherit" },
    );

    let gifPath = null;
    if (step.gif) {
      gifPath = join(clipsDir, `${step.name}.gif`);
      const palette = join(framesDir, "palette.png");
      const gifWidth = step.gifWidth ?? 480;
      const gifFps = Math.min(15, encodeFps);
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          mp4Path,
          "-vf",
          `fps=${gifFps},scale=${gifWidth}:-1:flags=lanczos,palettegen=stats_mode=diff`,
          palette,
        ],
        { stdio: "inherit" },
      );
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          mp4Path,
          "-i",
          palette,
          "-lavfi",
          `fps=${gifFps},scale=${gifWidth}:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3`,
          gifPath,
        ],
        { stdio: "inherit" },
      );
    }

    clips.push({
      name: step.name,
      mp4: mp4Path,
      gif: gifPath,
      frames: index,
      fps: encodeFps,
    });
    console.log(
      `CLIP ${step.name} (${index} frames @ ${encodeFps}fps) -> ${mp4Path}${gifPath ? ` + ${gifPath}` : ""}`,
    );
    return;
  }

  throw new Error(`Unknown step op: ${op}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.script || !args.out) {
    console.log(
      "Usage: node scripts/drive/run.mjs --script <file.json> --out <dir> [--url <http://...>] [--headless false] [--hide-demo-bar]",
    );
    process.exit(args.help ? 0 : 2);
  }

  const spec = JSON.parse(readFileSync(resolve(args.script), "utf8"));
  const outDir = resolve(args.out);
  mkdirSync(outDir, { recursive: true });

  const { chromium } = loadPlaywright();
  const started = args.url
    ? { server: null, origin: args.url.replace(/\/$/, ""), basePath: "" }
    : await startDemoServer();

  const reports = [];
  const shots = [];
  const clips = [];
  const tStart = Date.now();
  let failed = false;

  const browser = await chromium.launch({
    headless: args.headless,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });

  try {
    const viewport = spec.viewport ?? { width: 390, height: 844 };
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: spec.deviceScaleFactor ?? 2,
      isMobile: spec.isMobile ?? true,
      hasTouch: spec.hasTouch ?? true,
      reducedMotion: spec.reducedMotion ? "reduce" : "no-preference",
      colorScheme: spec.scheme === "dark" ? "dark" : "light",
    });

    if (spec.theme || spec.scheme) {
      const payload = appearancePayload(spec.theme, spec.scheme);
      await context.addInitScript((value) => {
        window.localStorage.setItem("lite:appearance", value);
      }, payload);
    }

    const nowParam = spec.now ?? "2026-12-27T12:00:00Z";
    const targetMs = /^-?\d+$/.test(String(nowParam))
      ? Number(nowParam)
      : Date.parse(String(nowParam));
    if (Number.isFinite(targetMs)) {
      await context.addInitScript((fixedStartMs) => {
        const RealDate = Date;
        const realBootMs = RealDate.now();
        const shiftedNow = () => fixedStartMs + (RealDate.now() - realBootMs);
        class ShiftedDate extends RealDate {
          constructor(...args) {
            if (args.length === 0) super(shiftedNow());
            else super(...args);
          }
          static now() {
            return shiftedNow();
          }
        }
        window.Date = ShiftedDate;
      }, targetMs);
    }

    context.on("request", (req) => {
      const url = req.url();
      if (!/^(blob|data):/.test(url)) {
        const reqOrigin = new URL(url).origin;
        if (reqOrigin !== new URL(started.origin).origin) {
          reports.push(`OUTSIDE_REQUEST ${url}`);
        }
      }
    });

    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (err) => reports.push(`PAGEERROR ${String(err)}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        reports.push(`CONSOLE_ERROR ${msg.text()}`);
      }
    });

    const ctx = {
      page,
      origin: started.origin,
      basePath: started.basePath,
      defaults: {
        now: spec.now ?? "2026-12-27T12:00:00Z",
        seed: spec.seed ?? "lite-drive-1",
        preview: args.url ? (spec.preview ?? "1") : undefined,
      },
      hideDemoBar: Boolean(args.hideDemoBar ?? spec.hideDemoBar),
      outDir,
      shots,
      clips,
    };

    for (const [idx, step] of (spec.steps ?? []).entries()) {
      try {
        await executeAction(ctx, step);
      } catch (err) {
        failed = true;
        reports.push(`STEP_ERROR[${idx}:${step.op}] ${String(err)}`);
        break;
      }
    }

    await context.close();
  } finally {
    await browser.close();
    started.server?.close();
  }

  let contactSheet = null;
  if (shots.length >= 2 && existsSync(CONTACT_SHEET_PY)) {
    contactSheet = join(outDir, "contact-sheet.png");
    try {
      execFileSync(
        "python3",
        [
          CONTACT_SHEET_PY,
          "--images",
          join(outDir, "shots"),
          "--out",
          contactSheet,
          "--cols",
          String(spec.contactSheetCols ?? 4),
        ],
        { stdio: "inherit" },
      );
    } catch (err) {
      reports.push(`CONTACT_SHEET_ERROR ${String(err)}`);
    }
  }

  for (const line of reports) console.log(`REPORT ${line}`);
  const status = failed || reports.length > 0 ? "PROBLEMS" : "CLEAN";
  const manifest = {
    name: spec.name ?? args.script,
    script: resolve(args.script),
    status,
    durationMs: Date.now() - tStart,
    shots,
    clips,
    contactSheet,
    reports,
  };
  writeFileSync(
    join(outDir, "run.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  console.log(
    `SUMMARY shots=${shots.length} clips=${clips.length} reports=${reports.length} ${status}`,
  );
  if (status !== "CLEAN") process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
