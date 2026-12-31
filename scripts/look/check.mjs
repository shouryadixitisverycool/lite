// Checks the app's source against the rules in docs/LOOK.md that a computer can judge.
//
//   node scripts/look/check.mjs            fails on anything new, and on a listed exception that's gone
//   node scripts/look/check.mjs --update   takes what's gone out of exceptions.json; never adds
//
// With LOOK_BASE set to a commit, it also fails if exceptions.json grew since then. CI sets it.

import { execFileSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/sync";
import { findFaults, HINTS, roleSizes } from "./rules.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = "apps/mobile/src";
const LIST = "scripts/look/exceptions.json";
const SKIP = /\.(test|testing|bench|d)\.tsx?$/;
const ALLOW =
  /(?:\/\/|\/\*)\s*look-ok\b[ \t]*([\w-]*)(:?)[ \t]*(.*?)(?:\*\/.*)?$/;

/** Reads `// look-ok text-size: fitted to its button`. It covers its own line, or the first code under it. */
function allowances(text) {
  const lines = text.split("\n");
  return lines.flatMap((line, i) => {
    const m = ALLOW.exec(line);
    if (!m) return [];
    const [, rule, colon, reason] = m;
    const alone = /^\s*(\{\s*)?(\/\/|\/\*)/.test(line);
    let covers = i;
    if (alone)
      do covers++;
      while (/^\s*(\/\/|\{?\s*\/\*|\*|$)/.test(lines[covers] ?? "end"));
    const problem = !Object.hasOwn(HINTS, rule)
      ? `look-ok needs a rule: ${Object.keys(HINTS).join(", ")}`
      : !colon || reason.trim().length < 8
        ? `look-ok needs a reason, like "// look-ok ${rule}: why it's right here"`
        : null;
    return [{ rule, line: i + 1, covers: covers + 1, problem, used: false }];
  });
}

/** TypeScript's parser, a process of its own. Close it when you're done. */
export const openParser = () => new API();

/** Every fault in `files` (path to text) that no look-ok covers, and every look-ok that's wrong. */
export function checkFiles(files, api) {
  const parse = (path, text, use) => {
    const held = api.createSourceFile(`/${path}`, text);
    try {
      return use(held.sourceFile);
    } finally {
      held.dispose();
    }
  };
  const sizes = parse("type.ts", files["ui/type.ts"] ?? "", roleSizes);
  if (sizes.length === 0) throw new Error("Found no text sizes in ui/type.ts");
  const faults = [];
  const problems = [];
  for (const [path, text] of Object.entries(files)) {
    const allowed = allowances(text);
    const starts = [0];
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
      starts.push(i + 1);
    const lineAt = (pos) => starts.findLastIndex((s) => s <= pos) + 1;
    for (const fault of parse(path, text, (f) => findFaults(path, f, sizes))) {
      const line = lineAt(fault.pos);
      const ok = allowed.find(
        (a) => !a.problem && a.rule === fault.rule && a.covers === line,
      );
      if (ok) ok.used = true;
      else faults.push({ path, line, rule: fault.rule, value: fault.value });
    }
    for (const a of allowed) {
      const problem =
        a.problem ??
        (a.used ? null : `Nothing here needs look-ok ${a.rule}. Remove it.`);
      if (problem) problems.push({ path, line: a.line, problem });
    }
  }
  return { faults, problems, sizes };
}

/** `{ path: { rule: { value: count } } }`, as in exceptions.json. */
export function countUp(faults) {
  const list = {};
  for (const { path, rule, value } of faults) {
    list[path] ??= {};
    list[path][rule] ??= {};
    list[path][rule][value] = (list[path][rule][value] ?? 0) + 1;
  }
  return list;
}

const entries = (list) =>
  Object.entries(list).flatMap(([path, rules]) =>
    Object.entries(rules).flatMap(([rule, values]) =>
      Object.entries(values).map(([value, count]) => ({
        path,
        rule,
        value,
        count,
      })),
    ),
  );
const countIn = (list, { path, rule, value }) =>
  list[path]?.[rule]?.[value] ?? 0;

/** What's new since the list was written, and what the list no longer needs. */
export function compare(faults, listed) {
  const now = countUp(faults);
  return {
    fresh: faults.filter((f) => countIn(now, f) > countIn(listed, f)),
    stale: entries(listed)
      .map((e) => ({ ...e, left: countIn(now, e) }))
      .filter((e) => e.left < e.count),
  };
}

/** The rules and values the list has more of than it had. Not by file, so code can move to another one. */
export function growth(before, after) {
  const total = (list) => {
    const sums = new Map();
    for (const { rule, value, count } of entries(list)) {
      const key = `${rule} ${value}`;
      sums.set(key, (sums.get(key) ?? 0) + count);
    }
    return sums;
  };
  const old = total(before);
  return [...total(after)]
    .filter(([key, count]) => count > (old.get(key) ?? 0))
    .map(([key, count]) => `${key}: ${old.get(key) ?? 0} before, ${count} now`);
}

/** The list with only what's still needed. */
export function shrink(faults, listed) {
  const now = countUp(faults);
  const kept = {};
  for (const e of entries(listed)) {
    const count = Math.min(e.count, countIn(now, e));
    if (count === 0) continue;
    kept[e.path] ??= {};
    kept[e.path][e.rule] ??= {};
    kept[e.path][e.rule][e.value] = count;
  }
  return kept;
}

function listAt(commit) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
  git("rev-parse", "--verify", `${commit}^{commit}`);
  // The commit that adds the list has nothing to compare with.
  if (!git("ls-tree", "--name-only", commit, LIST).trim()) return null;
  return JSON.parse(git("show", `${commit}:${LIST}`));
}

function main() {
  const files = Object.fromEntries(
    globSync("**/*.{ts,tsx}", { cwd: join(ROOT, SRC) })
      .filter((path) => !SKIP.test(path))
      .map((path) => path.replaceAll("\\", "/"))
      .sort()
      .map((path) => [path, readFileSync(join(ROOT, SRC, path), "utf8")]),
  );
  let listed = JSON.parse(readFileSync(join(ROOT, LIST), "utf8"));
  const api = openParser();
  const { faults, problems, sizes } = checkFiles(files, api);
  api.close();
  if (process.argv.includes("--update")) {
    listed = shrink(faults, listed);
    writeFileSync(join(ROOT, LIST), `${JSON.stringify(listed, null, 2)}\n`);
  }
  const { fresh, stale } = compare(faults, listed);
  const out = [];
  for (const rule of Object.keys(HINTS)) {
    const broken = fresh.filter((f) => f.rule === rule);
    for (const f of broken) {
      const known = countIn(listed, f);
      out.push(
        `${SRC}/${f.path}:${f.line} ${rule}: ${f.value}${known ? ` (the list allows ${known} in this file, and now there are more)` : ""}`,
      );
    }
    if (broken.length) out.push(`  ${HINTS[rule](sizes)}`);
  }
  for (const { path, line, problem } of problems)
    out.push(`${SRC}/${path}:${line} ${problem}`);
  if (fresh.length)
    out.push(
      'If one is right as it is, put "// look-ok <rule>: <reason>" on the line above it. Don\'t add to exceptions.json. The rules are in docs/LOOK.md.',
    );
  for (const { path, rule, value, count, left } of stale)
    out.push(
      `${LIST}: ${path} has ${left} of ${rule} ${value}, and the list says ${count}. Run node scripts/look/check.mjs --update.`,
    );
  const base = process.env.LOOK_BASE && listAt(process.env.LOOK_BASE);
  if (base)
    for (const line of growth(base, listed))
      out.push(
        `${LIST} can only get shorter. ${line}. Fix it, or use look-ok with a reason.`,
      );
  if (out.length) {
    console.error(out.join("\n"));
    process.exitCode = 1;
  } else
    console.log(
      `Checked the look of ${Object.keys(files).length} files. ${faults.length} listed exceptions.`,
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
