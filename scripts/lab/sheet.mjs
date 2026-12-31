// Every version of an experiment in every case, as screenshots and as pictures of five cases each. Rows are versions.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { loadPlaywright, ROOT } from "./labs.mjs";
import { DEFAULT_NOW, SWITCHES } from "./switches.mjs";

const PER_SHEET = 5;

/** The defaults, then one switch changed at a time. Theme colours change no layout, so one stands for all. */
function casesOf(experiment) {
  const all = Object.entries(SWITCHES).flatMap(([key, { values }]) =>
    values
      .slice(1)
      .filter(([value]) => key !== "theme" || value === "ocean")
      .filter(([value]) => key !== "w" || value !== "412")
      .map(([value]) => ({ [key]: value })),
  );
  const own = Object.entries(experiment.switches).flatMap(([key, values]) =>
    values.slice(1).map((value) => ({ [key]: value })),
  );
  return [{}, ...all, ...own];
}

export async function takeSheet({ experiment, port, out }) {
  const folders = new Set();
  const jobs = casesOf(experiment).flatMap((change, n) =>
    experiment.versions.map((v, row) => {
      const [[key, value] = ["defaults", ""]] = Object.entries(change);
      const name = [`${row}${n % PER_SHEET}`, v, key, value]
        .filter(Boolean)
        .join("-");
      const folder = join(out, `shots-${Math.floor(n / PER_SHEET) + 1}`);
      folders.add(folder);
      return { change, v, name, folder };
    }),
  );
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true }); // An earlier run's.
    mkdirSync(folder, { recursive: true });
  }
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const problems = [];

  async function shoot(context, { change: { w, ...change }, v, name, folder }) {
    const page = await context.newPage();
    await page.setViewportSize({ width: Number(w ?? 412), height: 892 });
    page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
    const { path } = experiment;
    const query = new URLSearchParams({
      exp: experiment.id,
      v,
      now: DEFAULT_NOW,
      seed: "lab",
      ...change,
    });
    try {
      await page.goto(
        `http://127.0.0.1:${port}${path}${path.includes("?") ? "&" : "?"}${query}`,
      );
      await page.waitForFunction(() => window.lab?.ready, null, {
        timeout: 30_000,
      });
      // Some rows load a moment later. Wait until nothing on the page has changed for half a second.
      await page.evaluate(async () => {
        let same = 0;
        let last = "";
        for (let i = 0; i < 50 && same < 5; i++) {
          await new Promise((r) => setTimeout(r, 100));
          const now = document.body.textContent;
          same = now === last ? same + 1 : 0;
          last = now;
        }
      });
    } catch (e) {
      problems.push(`${name}: ${e.message.split("\n")[0]}`);
    }
    await page.screenshot({
      path: join(folder, `${name}.png`),
    });
    await page.close();
  }

  // Four at a time. More would slow the others down on a shared machine.
  const queue = [...jobs];
  await Promise.all(
    [1, 2, 3, 4].map(async () => {
      // One each, because only one tab of a browser profile can have the phone's saved settings open.
      const context = await browser.newContext({
        isMobile: true,
        hasTouch: true,
      });
      for (let job = queue.shift(); job; job = queue.shift())
        await shoot(context, job);
    }),
  );
  await browser.close();

  const sheets = [...folders].map((folder, i) => {
    const file = join(out, `sheet-${i + 1}.png`);
    execFileSync("python3", [
      join(ROOT, "scripts/drive/contact_sheet.py"),
      ...["--images", folder, "--out", file, "--width", "240"],
      ...[
        "--cols",
        String(readdirSync(folder).length / experiment.versions.length),
      ],
    ]);
    return file;
  });
  return { sheets, count: jobs.length, problems };
}
