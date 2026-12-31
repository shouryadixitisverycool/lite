// Opens the built browser demo in Chromium and fails if it asks for anything
// outside its own site, or shows a way to sign in. See README.md.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const mobile = fileURLToPath(new URL("../../apps/mobile/", import.meta.url));
const dist = join(mobile, "dist/demo");
const { basePath } = JSON.parse(
  readFileSync(join(mobile, "demo.config.json"), "utf8"),
);
const JUN = "00000000-0000-7000-8000-00000000f002";
// As long as a real one, or the app calls it broken without asking a server.
const INVITE = "a-made-up-invite-token".padEnd(43, "x");
const ROUTES = [
  "/",
  "/?preview=0",
  "/?preview=idle",
  "/workout?preview=false",
  "/friends",
  `/friend/${JUN}`,
  `/compare/${JUN}`,
  "/leaderboards",
  "/achievements",
  "/history",
  "/recap",
  "/recap/group",
  "/routines",
  "/exercises",
  "/settings",
  "/settings/account",
  "/settings/appearance",
  "/settings/friends",
  "/settings/gym",
  "/settings/import-hevy",
  "/settings/rest",
  "/settings/rests",
  "/settings/weights",
  "/settings/zen",
  "/add-friend",
  `/invite?server=https%3A%2F%2Flite.example.com&token=${INVITE}`,
  "/join/7KQ2M-XW9PD-0F3RT-HB8NC",
  "/sign-in",
  "/routines/edit",
  "/exercises/edit",
  "/achievements/workouts",
  "/dev/stage",
  "/dev/stepper",
  "/_sitemap",
];
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
};
const PHONE = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
};

/** Like GitHub Pages: 404.html for a path with no file, and nothing outside the base path or in a dot folder. */
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const path = decodeURIComponent(pathname);
  let file = join(dist, normalize(path.slice(basePath.length)));
  if (path === `${basePath}/`) file = join(dist, "index.html");
  const found =
    path.startsWith(`${basePath}/`) &&
    !path.includes("/.") &&
    existsSync(file) &&
    statSync(file).isFile();
  if (!found) file = join(dist, "404.html");
  res.writeHead(found ? 200 : 404, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
  });
  res.end(readFileSync(file));
});

let browser;
let origin;
before(async () => {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
});
after(async () => {
  await browser?.close();
  server.close();
});

/** A page that notes everything it asks for outside the site, and every crash. */
async function open(t, options) {
  const context = await browser.newContext({ ...PHONE, ...options });
  t.after(() => context.close());
  const outside = [];
  const crashes = [];
  const note = (url) => {
    if (!/^(blob|data):/.test(url) && new URL(url).origin !== origin)
      outside.push(url);
  };
  context.on("request", (r) => note(r.url()));
  context.setDefaultTimeout(15_000);
  const page = await context.newPage();
  page.on("websocket", (s) => outside.push(s.url()));
  page.on("pageerror", (e) => crashes.push(String(e)));
  return { page, outside, crashes };
}

const ready = (frame) =>
  frame.getByRole("link", { name: "Get the app" }).waitFor();

async function noSignIn(page, route) {
  // The bar shows before the app below it, and even when that can't open.
  await page
    .locator("body", { hasText: /Get the app\s*\S/ })
    .waitFor({ state: "attached" });
  assert.equal(
    await page.locator('input[type="password"]').count(),
    0,
    `${route} asks for a password`,
  );
  const text = await page.locator("body").innerText();
  assert.doesNotMatch(text, /couldn't open/i, route);
  assert.doesNotMatch(
    text,
    /sign in|sign out|create account|get started/i,
    route,
  );
}

// The page's own policy would hide a request the app tries to make, so it's off here.
const NO_POLICY = { bypassCSP: true };

test("no link reaches sign-in or a server", async (t) => {
  // A few at a time, since each one draws 3D without a GPU.
  const queue = [...ROUTES];
  const worker = async () => {
    for (let route = queue.shift(); route; route = queue.shift()) {
      const { page, outside, crashes } = await open(t, NO_POLICY);
      // Another app on this origin, or an old build, could have left a sign-in.
      await page.addInitScript(() => {
        localStorage.setItem(
          "lite:session",
          JSON.stringify({
            serverUrl: "https://real.example.com",
            user: { id: "00000000-0000-7000-8000-0000000000aa", username: "x" },
            deviceId: "00000000-0000-7000-8000-0000000000ab",
            token: "left-over",
          }),
        );
      });
      await page.goto(origin + basePath + route);
      await ready(page);
      await page.waitForTimeout(700);
      await noSignIn(page, route);
      assert.deepEqual(outside, [], `${route} asked for something outside`);
      assert.deepEqual(crashes, [], `${route} crashed`);
      await page.context().close();
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
});

test("inviting, accepting and lifting stay on the page", async (t) => {
  const { page, outside, crashes } = await open(t, NO_POLICY);
  await page.goto(`${origin + basePath}/add-friend`);
  await page.getByText("Create invite link").click();
  await page.getByText("The demo has no server.").first().waitFor();
  await page.getByRole("tab", { name: "New to lite" }).click();
  await page.getByText("Create sign-up invite").click();

  await page.goto(
    `${origin + basePath}/invite?server=https%3A%2F%2Flite.example.com&token=${INVITE}`,
  );
  await page.getByText("Accept invite").click();
  await page.getByText("The demo has no server.").waitFor();

  await page.goto(`${origin + basePath}/workout`);
  const lift = await page.locator("canvas").first().boundingBox();
  await page.waitForTimeout(500);
  await page.touchscreen.tap(lift.x + lift.width / 2, lift.y + 90);
  await page.waitForTimeout(500);
  assert.deepEqual(outside, []);
  assert.deepEqual(crashes, []);
});

test("a workout, a friend's workout and an exercise stay on the page", async (t) => {
  const { page, outside, crashes } = await open(t, NO_POLICY);
  const steps = [
    ["/history", /^Upper, .* sets/, /\/history\/.+/],
    [`/friend/${JUN}`, /^Push, .* sets/, /\/friend-workout\/.+/],
    ["/exercises", "Details for Barbell Squat", /\/exercises\/.+/],
  ];
  for (const [from, name, to] of steps) {
    await page.goto(origin + basePath + from);
    await page.getByRole("button", { name }).first().click();
    await page.waitForURL(to);
    await page.waitForTimeout(700);
    await noSignIn(page, page.url());
  }
  assert.deepEqual(outside, []);
  assert.deepEqual(crashes, []);
});

test("the page's policy allows the demo and nothing outside", async (t) => {
  const { page, crashes } = await open(t);
  await page.addInitScript(() => {
    window.refused = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      window.refused.push(`${e.effectiveDirective} ${e.blockedURI}`),
    );
  });
  await page.goto(`${origin + basePath}/friends`);
  await ready(page);
  await page.waitForTimeout(1500);
  assert.deepEqual(await page.evaluate(() => window.refused), []);
  assert.deepEqual(crashes, []);
  await page.evaluate(() =>
    fetch("https://lite.example.com/v1/meta").catch(() => {}),
  );
  await page.waitForFunction(() =>
    window.refused.some((r) =>
      r.startsWith("connect-src https://lite.example"),
    ),
  );
});

test("the demo's bar leaves a small phone's workout alone", async (t) => {
  const { page } = await open(t, {
    ...NO_POLICY,
    viewport: { width: 360, height: 560 },
  });
  await page.goto(`${origin + basePath}/friends`);
  await ready(page);
  await page.goto(`${origin + basePath}/workout`);
  const rest = page.getByText("3:00", { exact: true }).first();
  await rest.waitFor();
  await page.waitForTimeout(1000);
  const box = await rest.boundingBox();
  // The label sits in the middle of a button 48 high.
  assert.ok(box.y + box.height / 2 + 24 <= 560, "the rest buttons are cut off");
  assert.equal(
    await page.getByRole("link", { name: "Get the app" }).count(),
    0,
  );
});

test("a computer gets one phone-sized demo", async (t) => {
  const { page, outside, crashes } = await open(t, {
    ...NO_POLICY,
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    hasTouch: false,
  });
  await page.goto(`${origin + basePath}/friends`);
  const demo = page.frameLocator("iframe");
  await ready(demo);
  assert.equal(await page.getByRole("link").count(), 0);
  const box = await page.locator("iframe").boundingBox();
  assert.ok(box.width <= 412 && box.height <= 800);
  assert.deepEqual(outside, []);
  assert.deepEqual(crashes, []);
});
