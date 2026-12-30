import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "lab-notes-"));
process.env.LITE_LAB_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { addNote, answerNote, resolveNote, setVerdict } = await import(
  "./notes.mjs"
);
const { loadBoard } = await import("../review-board/store.mjs");
const { BOARD } = await import("./labs.mjs");

const from = {
  exp: "home",
  v: "A",
  state: { data: "rest" },
  link: "/lab/?exp=home&v=A",
};
const cards = () => loadBoard(BOARD).cards;
const stored = (id) => cards().find((c) => c.id === id);

test("a note goes from open to answered, back to open, and to checked", () => {
  const { id } = addNote(
    { ...from, text: "Too big", x: 0.5, y: 2 },
    "branch",
    0,
  );
  assert.equal(stored(id).marks[0].y, 1);
  assert.deepEqual(stored(id).lab.state, { data: "rest" });

  resolveNote(id, "Smaller now");
  assert.deepEqual(
    [stored(id).marks[0].resolved, stored(id).marks[0].checked],
    [true, false],
  );

  answerNote({ id, ok: false, text: "Still big" });
  assert.equal(stored(id).marks[0].resolved, false);
  assert.match(stored(id).marks[0].text, /Too big\nStill open: Still big/);

  resolveNote(id, "Half the size");
  answerNote({ id, ok: true });
  assert.equal(stored(id).marks[0].checked, true);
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
