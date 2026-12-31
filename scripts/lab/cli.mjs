#!/usr/bin/env node
// `pnpm lab <command>`. See scripts/lab/README.md.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { loadBoard } from "../review-board/store.mjs";
import { BOARD, HOME, LABS, ROOT, readExperiments, readLabs } from "./labs.mjs";
import {
  askAgain,
  isOpen,
  pickedIn,
  progressOf,
  readCards,
  resolveNote,
  startNote,
  stillOpen,
} from "./notes.mjs";
import { takeSheet } from "./sheet.mjs";

const HELP = `pnpm lab up      Start this checkout's lab as a service and print its link.
                 New notes go to the T3 Code thread that works here. --thread <id> names another
pnpm lab down    Stop it and take its link away
pnpm lab links   Every running lab

pnpm lab notes [--exp home] [--json]   This checkout's open notes, likes and picks, with screenshots and links.
                 This marks them as seen, and the user sees that. --all adds the finished ones,
                 and --every-lab the ones that belong to other checkouts
pnpm lab working <id> ["what you'll do"]       Say that you started on a note or a pick
pnpm lab resolve <id> "what you changed"      Answer it. The user sees the reply and checks it
pnpm lab again <experiment>    Put a picked one back in the list, because it changed since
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
/** Whether a port's entry is a lab's own, and not someone else's from while the lab was down. */
const isOurServe = (port) =>
  Object.entries(served().Web ?? {}).some(
    ([host, { Handlers }]) =>
      portOf(host) === port &&
      Handlers?.["/"]?.Proxy === `http://127.0.0.1:${port}`,
  );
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

/** The T3 Code thread to tell about new notes, and what a service needs to do that. */
function findAgent(thread) {
  const { T3CODE_THREAD_ID: own, T3CODE_HOME: home } = process.env;
  const { stdout } = spawnSync("sh", ["-c", "command -v t3"], {
    encoding: "utf8",
  });
  const t3 = stdout.trim();
  const id = thread ?? own;
  if (!t3 || !id) return null;
  const asked = spawnSync(
    t3,
    ["thread", "show", id, "--messages", "1", "--json"],
    { encoding: "utf8", timeout: 30_000 },
  );
  if (asked.status !== 0) {
    if (thread) fail(asked.stderr.trim());
    return null;
  }
  const { worktreePath, parentThreadId } = JSON.parse(asked.stdout).thread;
  // Someone else's thread may start this lab again, and a helper's thread ends before the notes come.
  if (!thread && (worktreePath !== ROOT || parentThreadId)) return null;
  return { thread: id, t3, home };
}

async function up(...rest) {
  const { values } = parseArgs({
    args: rest,
    options: { thread: { type: "string" } },
  });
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
      .replace(/^-/, "")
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
  lab.agent = findAgent(values.thread) ?? lab.agent;
  if (!lab.agent)
    console.error(
      "No agent hears about new notes. To name one: pnpm lab up --thread <T3 Code thread id>",
    );
  const { name, port, url } = lab;
  if (!isOurServe(port) && served().TCP?.[port])
    fail(
      `Something else is served on port ${port} now. Run \`pnpm lab down\` and then \`pnpm lab up\` for a new one.`,
    );

  mkdirSync(UNITS, { recursive: true });
  writeFileSync(
    join(UNITS, unitOf(name)),
    `[Unit]
Description=lite UI lab for ${name}
ConditionPathExists=${ROOT}/scripts/lab/server.mjs

[Service]
WorkingDirectory=${ROOT}
Environment=PATH=${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin
Environment="LITE_LAB_HOME=${HOME}"
ExecStart=${process.execPath} --disable-warning=MODULE_TYPELESS_PACKAGE_JSON ${ROOT}/scripts/lab/server.mjs --port ${port} --name ${name}
Restart=always
RestartSec=3
MemoryMax=4G

[Install]
WantedBy=default.target
`,
  );
  // Running labs read this at any moment, so it can't be there half written.
  const record = join(LABS, `${name}.json`);
  writeFileSync(`${record}.part`, `${JSON.stringify(lab, null, 2)}\n`);
  renameSync(`${record}.part`, record);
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
    if (ready) {
      await sayHidden();
      return console.log(`${url}/lab/`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return fail(
    `The lab didn't answer. Look at: journalctl --user -u ${unitOf(name)}`,
  );
}

/** A new experiment with the name of an old one would be hidden by the old one's pick. */
async function sayHidden() {
  const picked = pickedIn(loadBoard(BOARD).cards);
  const hidden = (await readExperiments(ROOT)).filter(
    (e) => e.picked || picked.has(e.id),
  );
  if (hidden.length)
    console.error(
      `Picked, so not in the list: ${hidden.map((e) => e.id).join(", ")}. To put one back: pnpm lab again <experiment>, or take picked out of its index.ts`,
    );
}

function down() {
  const lab = mine() ?? fail("This checkout has no lab running.");
  spawnSync("systemctl", ["--user", "disable", "--now", unitOf(lab.name)], {
    stdio: "ignore",
  });
  rmSync(join(UNITS, unitOf(lab.name)), { force: true });
  run("systemctl", ["--user", "daemon-reload"]);
  if (isOurServe(lab.port)) serve(`--https=${lab.port}`, "off");
  rmSync(join(LABS, `${lab.name}.json`), { force: true });
  console.log(`Stopped ${lab.name}. Its notes are kept.`);
}

function links() {
  for (const { name, url, dir } of readLabs())
    console.log(`${name}\n  ${url}/lab/\n  ${dir}`);
}

const STATES = {
  sent: "new",
  seen: "read, not started",
  working: "being worked on",
  ready: "waiting for the user's check",
  done: "checked",
};

function notes(...rest) {
  const { values } = parseArgs({
    args: rest,
    options: {
      exp: { type: "string" },
      all: { type: "boolean" },
      "every-lab": { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const labs = readLabs();
  const here = mine()?.name;
  // Another checkout's agent would never hear about a note that this one marked as seen.
  if (!here && !values["every-lab"])
    fail(
      "This checkout has no lab running. Run `pnpm lab up`, or add --every-lab.",
    );
  const cards = readCards(
    (c) =>
      (values["every-lab"] || c.lab.worktree === here) &&
      (!values.exp || c.lab.exp === values.exp) &&
      (values.all || isOpen(c)),
  ).map((c) => {
    const from = labs.find((lab) => lab.name === c.lab.worktree) ?? mine();
    const [mark] = c.marks;
    const { state, at, reply } = progressOf(c);
    return {
      id: c.id,
      experiment: c.lab.exp,
      version: c.lab.v,
      ...(mark
        ? {
            text: mark.text,
            spot: { x: mark.x, y: mark.y },
          }
        : {
            verdict:
              { approved: "like", rejected: "dislike" }[c.status] ?? null,
            pick: Boolean(c.pick),
            again: Boolean(c.again),
            // A note has this in its text.
            stillOpen: stillOpen(c),
            pickMoved: !c.pick && Boolean(c.log?.at(-1).moved),
          }),
      state,
      stateAt: at,
      reply,
      near: c.lab.near,
      screen: c.lab.path,
      switches: c.lab.state,
      worktree: c.lab.worktree,
      screenshot: c.asset && join(HOME, c.asset),
      link: `${from?.url ?? ""}${c.lab.link}${mark ? `&note=${c.id}` : ""}`,
      createdAt: c.createdAt,
    };
  });
  if (values.json) return console.log(JSON.stringify(cards, null, 2));
  if (!cards.length) return console.log("No open notes.");
  for (const c of cards) {
    const where = `${c.experiment} ${c.version}`;
    if (c.text) {
      console.log(
        `\n${c.id}  ${where}  ${STATES[c.state]}\n  ${c.text.replaceAll("\n", "\n  ")}`,
      );
      const { label, components } = c.near;
      console.log(
        `  At: ${[label && `"${label}"`, components.join(" < ")].filter(Boolean).join(", ")}`,
      );
    } else
      console.log(
        `\n${c.id}  ${where}  ${[c.verdict, c.pick && "picked", c.again && "back in the list since", c.pickMoved && "no longer picked"].filter(Boolean).join(", ") || "taken back"}  ${STATES[c.state]}`,
      );
    if (c.stillOpen) console.log(`  Not yet: ${c.stillOpen}`);
    if (c.reply) console.log(`  Reply: ${c.reply}`);
    console.log(`  Screenshot: ${c.screenshot ?? "none"}\n  Link: ${c.link}`);
  }
}

function working(id, ...words) {
  if (!id) fail('Usage: pnpm lab working <id> ["what you\'ll do"]');
  startNote(id, words.join(" "));
  console.log(`${id} now says "Being worked on".`);
}

function resolve(id, ...words) {
  const reply = words.join(" ").trim();
  if (!id || !reply) fail('Usage: pnpm lab resolve <id> "what you changed"');
  const { lab } = resolveNote(id, reply);
  console.log(
    `Resolved. ${lab.exp} ${lab.v} now shows your reply for the user to check.`,
  );
}

function again(exp) {
  if (!exp) fail("Usage: pnpm lab again <experiment>");
  askAgain(exp);
  console.log(`${exp} is back in the list until the user picks again.`);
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
const commands = { up, down, links, notes, working, resolve, again, sheet };
if (!commands[command]) fail(HELP);
try {
  await commands[command](...args);
} catch (e) {
  fail(e.message);
}
