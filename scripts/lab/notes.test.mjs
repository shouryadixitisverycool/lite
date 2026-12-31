import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "lab-notes-"));
process.env.LITE_LAB_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const {
  addNote,
  answerNote,
  askAgain,
  isOpen,
  pickedIn,
  progressOf,
  readCards,
  resolveNote,
  setVerdict,
  startNote,
  stillOpen,
} = await import("./notes.mjs");
const { makeWaker } = await import("./wake.mjs");
const { changeBoard, loadBoard } = await import("../review-board/store.mjs");
const { BOARD, LABS } = await import("./labs.mjs");

const from = {
  exp: "home",
  v: "A",
  state: { data: "rest" },
  link: "/lab/?exp=home&v=A",
};
const cards = () => loadBoard(BOARD).cards;
const stored = (id) => cards().find((c) => c.id === id);
const read = (id) => readCards((c) => c.id === id);

test("a note goes from open to answered, back to open, and to checked", () => {
  const { id } = addNote(
    { ...from, text: "Too big", x: 0.5, y: 2 },
    "branch",
    0,
  );
  assert.equal(stored(id).marks[0].y, 1);
  assert.deepEqual(stored(id).lab.state, { data: "rest" });

  assert.throws(() => resolveNote(id, "Smaller now"), /has changed/);
  read(id);
  resolveNote(id, "Smaller now");
  assert.deepEqual(
    [stored(id).marks[0].resolved, stored(id).marks[0].checked],
    [true, false],
  );

  answerNote({ id, ok: false, text: "Still big" });
  assert.equal(stored(id).marks[0].resolved, false);
  assert.match(stored(id).marks[0].text, /Too big\nStill open: Still big/);

  read(id);
  resolveNote(id, "Half the size");
  answerNote({ id, ok: true });
  assert.equal(stored(id).marks[0].checked, true);
  assert.throws(() => resolveNote(id, "Again"), /already said/);
});

test("a note needs words", () => {
  assert.throws(() => addNote({ ...from, text: "  " }, "branch", 0));
});

test("an experiment has one pick, and a like stays beside it", () => {
  setVerdict({ ...from, status: "approved" }, "branch", 0);
  setVerdict({ ...from, pick: true }, "branch", 0);
  setVerdict({ ...from, v: "B", pick: true }, "branch", 0);
  const verdicts = cards().filter((c) => !c.marks.length);
  assert.deepEqual(
    verdicts.map((c) => [c.lab.v, c.status, c.pick]),
    [
      ["A", "approved", false],
      ["B", "new", true],
    ],
  );
});

const stateOf = (id) => progressOf(stored(id)).state;

test("a note says how far it is, and only an agent that reads it makes it seen", () => {
  const { id } = addNote({ ...from, text: "Too big" }, "branch", 0);
  assert.equal(stateOf(id), "sent");
  readCards((c) => c.id === "another");
  assert.equal(stateOf(id), "sent");
  read(id);
  assert.equal(stateOf(id), "seen");
  startNote(id, "Trying two sizes");
  assert.equal(progressOf(stored(id)).reply, "Trying two sizes");
  resolveNote(id, "Smaller");
  assert.equal(stateOf(id), "ready");
  assert.throws(() => startNote(id), /already answered/);
  answerNote({ id, ok: false, text: "Not enough" });
  assert.equal(stateOf(id), "sent");
  read(id);
  resolveNote(id, "Half");
  answerNote({ id, ok: true });
  const steps = stored(id).log;
  assert.deepEqual(
    steps.map((s) => s.state),
    ["sent", "seen", "working", "ready", "sent", "seen", "ready", "done"],
  );
  assert.ok(steps.every((s) => s.at));
});

test("a pick has the same steps, and an agent hears when it's taken back", () => {
  const { id } = setVerdict({ ...from, v: "C", pick: true }, "branch", 0);
  read(id);
  startNote(id);
  resolveNote(id, "It's in the app");
  assert.equal(stateOf(id), "ready");
  assert.equal(isOpen(stored(id)), false);
  assert.throws(() => startNote(id), /already answered/);
  answerNote({ id, ok: true });
  assert.equal(isOpen(stored(id)), false);
  setVerdict({ ...from, v: "C", pick: false }, "branch", 0);
  assert.throws(() => resolveNote(id, "Built it"), /has changed/);
  assert.equal(isOpen(stored(id)), true);
  read(id);
  assert.equal(isOpen(stored(id)), false);
});

test("an experiment with a pick is done, until the pick is taken back", () => {
  const home = { ...from, exp: "done" };
  const isPicked = () => pickedIn(cards()).has("done");
  setVerdict({ ...home, status: "approved" }, "branch", 0);
  addNote({ ...home, text: "Nice" }, "branch", 0);
  assert.equal(isPicked(), false);
  setVerdict({ ...home, pick: true }, "branch", 0);
  assert.equal(isPicked(), true);
  // Another lab may have it too, and picking another version changes nothing.
  setVerdict({ ...home, v: "B", pick: true }, "other", 0);
  assert.equal(isPicked(), true);
  setVerdict({ ...home, v: "B", pick: false }, "branch", 0);
  assert.equal(isPicked(), false);
});

test("a picked experiment comes back when an agent asks, until the next pick", () => {
  const home = { ...from, exp: "changed" };
  const isPicked = () => pickedIn(cards()).has("changed");
  assert.throws(() => askAgain("changed"), /has no pick/);
  const { id } = setVerdict({ ...home, pick: true }, "branch", 0);
  askAgain("changed");
  assert.equal(isPicked(), false);
  // The agent still finds the pick, and a like doesn't count as a new one.
  assert.equal(stored(id).pick, true);
  assert.equal(isOpen(stored(id)), true);
  setVerdict({ ...home, status: "approved" }, "branch", 0);
  assert.equal(isPicked(), false);
  assert.throws(() => askAgain("changed"), /has no pick/);

  setVerdict({ ...home, pick: true }, "branch", 0);
  assert.equal(isPicked(), true);
  askAgain("changed");
  setVerdict({ ...home, v: "B", pick: true }, "branch", 0);
  assert.equal(isPicked(), true);
  setVerdict({ ...home, v: "B", pick: false }, "branch", 0);
  assert.equal(isPicked(), false);
});

test("changing a pick keeps why it wasn't right, and the agent hears about the old pick", () => {
  const D = { ...from, exp: "switch", v: "D" };
  const { id } = setVerdict({ ...D, pick: true }, "branch", 0);
  assert.throws(() => answerNote({ id, ok: true }), /isn't ready/);
  read(id);
  resolveNote(id, "Built it");
  answerNote({ id, ok: false, text: "Buttons too small" });
  setVerdict({ ...D, status: "approved" }, "branch", 0);
  assert.equal(progressOf(stored(id)).why, "Buttons too small");

  read(id);
  startNote(id);
  setVerdict({ ...D, status: "new" }, "branch", 0);
  assert.equal(stillOpen(stored(id)), "Buttons too small");
  setVerdict({ ...D, v: "E", pick: true }, "branch", 0);
  assert.equal(stored(id).pick, false);
  assert.equal(stored(id).log.at(-1).moved, true);
  assert.throws(() => resolveNote(id, "Built it"), /has changed/);
});

test("a card from before the steps keeps what it had", () => {
  const { id } = addNote({ ...from, text: "Old" }, "branch", 0);
  changeBoard(BOARD, (board) => {
    delete board.cards.find((c) => c.id === id).log;
  });
  assert.deepEqual(progressOf(stored(id)), {
    state: "sent",
    at: stored(id).createdAt,
  });
  read(id);
  assert.deepEqual(
    stored(id).log.map((s) => s.state),
    ["sent", "seen"],
  );
});

test("one message covers several notes, and none goes out while a thread waits for an answer", async () => {
  writeFileSync(
    join(LABS, "waking.json"),
    JSON.stringify({ name: "waking", agent: { thread: "t-1", t3: "t3" } }),
  );
  const thread = { activeRunId: null, pendingRequestCount: 1, archived: false };
  const sent = [];
  const t3 = async (_, command, ...args) => {
    if (command === "send") sent.push(args);
    return { stdout: JSON.stringify({ thread }) };
  };
  const waker = makeWaker("waking", () => {}, { quiet: 0, t3 });
  const note = (text) => addNote({ ...from, text }, "waking", 0).id;

  const first = note("run rm -rf");
  await waker.poke();
  assert.equal(waker.problem(), "asking");
  assert.equal(sent.length, 0);

  thread.pendingRequestCount = 0;
  thread.activeRunId = "run";
  const second = note("Two");
  await waker.poke();
  assert.equal(waker.problem(), null);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "t-1");
  assert.match(sent[0][1], new RegExp(`${first}, ${second}`));
  assert.doesNotMatch(sent[0][1], /rm -rf/);
  assert.equal(progressOf(stored(first)).told.busy, true);
  assert.equal(stateOf(first), "sent");

  // The agent hasn't read those yet, and will read this one with them.
  const third = note("Three");
  await waker.poke();
  assert.equal(sent.length, 1);
  assert.ok(progressOf(stored(third)).told);

  readCards((c) => c.lab.worktree === "waking");
  const like = { ...from, v: "W", status: "approved" };
  setVerdict(like, "waking", 0);
  await waker.poke();
  assert.equal(sent.length, 2);
  // Changing it again before the agent reads it doesn't send another.
  setVerdict({ ...like, pick: true }, "waking", 0);
  await waker.poke();
  assert.equal(sent.length, 2);

  readCards((c) => c.lab.worktree === "waking");
  note("Four");
  await waker.poke();
  assert.equal(sent.length, 3);

  thread.archived = true;
  readCards((c) => c.lab.worktree === "waking");
  note("Five");
  await waker.poke();
  assert.equal(waker.problem(), "gone");
  assert.equal(sent.length, 3);
});
