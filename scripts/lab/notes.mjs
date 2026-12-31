// The lab's notes, kept as cards on a review board. A note is a card with one mark, and a verdict is a card with none.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { addCard, changeBoard, loadBoard } from "../review-board/store.mjs";
import { BOARD, loadPlaywright } from "./labs.mjs";

const text = (value, max) =>
  String(value ?? "")
    .trim()
    .slice(0, max);
const now = () => new Date().toISOString();
const share = (value) => Math.min(1, Math.max(0, Number(value) || 0));

/** What the card is about: version, switches, link and what was under the finger. */
const about = (sent, lab) => ({
  exp: text(sent.exp, 60),
  v: text(sent.v, 10),
  state: Object.fromEntries(
    Object.entries(sent.state ?? {}).map(([k, v]) => [
      text(k, 40),
      text(v, 60),
    ]),
  ),
  link: text(sent.link, 600),
  path: text(sent.path, 300),
  near: {
    label: text(sent.near?.label, 200),
    components: (sent.near?.components ?? [])
      .slice(0, 4)
      .map((c) => text(c, 60)),
  },
  page: text(sent.page, 300),
  scroll: (Array.isArray(sent.scroll) ? sent.scroll : [])
    .slice(0, 100)
    .map((top) => Number(top) || 0),
  worktree: lab,
});

/**
 * How far a note or a verdict has come: `sent`, `seen` by an agent, `working`, `ready` for the user to check, `done`.
 * A card's `log` has every step that happened. Cards from before the log only have what their mark says.
 */
export function progressOf(card) {
  const last = card.log?.at(-1) ?? { state: "sent", at: card.createdAt };
  const [mark] = card.marks;
  const state = !mark?.resolved ? null : mark.checked ? "done" : "ready";
  if (!state || state === last.state) return last;
  return { state, reply: mark.reply };
}

/** How long a message to the agent counts as on its way. After that it may be lost. */
const TOLD_LASTS = 10 * 60_000;
export const isOnItsWay = (told) =>
  Boolean(told) && Date.now() - Date.parse(told.at) < TOLD_LASTS;

/** The next step. A new one takes the place of an earlier one of the same kind. */
function log(card, state, more = {}) {
  const steps = card.log ?? [progressOf(card)];
  const last = steps.at(-1);
  const same = last.state === state;
  card.log = same ? steps.slice(0, -1) : steps;
  card.log.push({
    state,
    at: now(),
    // The agent reads what's there when it gets the message, so it needs no second one.
    ...(same && isOnItsWay(last.told) && { told: last.told }),
    ...(same && last.why && { why: last.why }),
    ...more,
  });
}

export const hasVerdict = (card) =>
  Boolean(card.pick) || ["approved", "rejected"].includes(card.status);

/** A pick the user made. It stops counting when an agent asks for a new look. */
const counts = (card) =>
  Boolean(card.lab && card.pick && !card.again && !card.marks.length);

/** The experiments that have a pick, so there's nothing left to review in them. */
export const pickedIn = (cards) =>
  new Set(cards.filter(counts).map((card) => card.lab.exp));

/** Why the user's last "Not yet" was, until the agent answers again. */
export const stillOpen = ({ log: steps = [] }) =>
  steps
    .slice(steps.findLastIndex((step) => step.state === "ready") + 1)
    .findLast((step) => step.why)?.why;

/** What an agent still has to deal with. A verdict the user took back counts until an agent has read that. */
export const isOpen = (card) => {
  const { state } = progressOf(card);
  if (["ready", "done"].includes(state)) return false;
  return (
    card.marks.length > 0 ||
    hasVerdict(card) ||
    (Boolean(card.log) && state === "sent")
  );
};

export function addNote(sent, lab, port) {
  const note = text(sent.text, 4000);
  if (!note) throw new Error("A note needs words");
  const where = about(sent, lab);
  const card = changeBoard(BOARD, (board) => {
    const added = addCard(BOARD, board, {
      id: `n${board.cards.length + 1}-${randomUUID().slice(0, 4)}`,
      title: `${where.exp} ${where.v}`,
      group: where.exp,
      status: "needs-work",
    });
    added.lab = where;
    added.log = [{ state: "sent", at: added.createdAt }];
    added.marks.push({
      id: added.id,
      text: note,
      author: "human",
      time: null,
      x: share(sent.x),
      y: share(sent.y),
      resolved: false,
      createdAt: added.createdAt,
    });
    return added;
  });
  void takeShot(card.id, sent, port);
  return card;
}

/** Like, dislike or neither, and the one pick of an experiment. */
export function setVerdict(sent, lab, port) {
  const where = about(sent, lab);
  const id = `v-${where.exp}-${where.v}`.replace(/[^\w-]/g, "_");
  const card = changeBoard(BOARD, (board) => {
    const mine =
      board.cards.find((c) => c.id === id) ??
      addCard(BOARD, board, {
        id,
        title: `${where.exp} ${where.v}`,
        group: where.exp,
      });
    mine.lab = where;
    if ("status" in sent)
      mine.status = ["approved", "rejected"].includes(sent.status)
        ? sent.status
        : "new";
    if ("pick" in sent)
      for (const c of board.cards)
        if (c.lab?.exp === where.exp && !c.marks.length) {
          // The agent may be building the one you picked before.
          if (c.pick && c.id !== id) log(c, "sent", { moved: true });
          c.pick = c.id === id && Boolean(sent.pick);
          delete c.again;
        }
    log(mine, "sent");
    return mine;
  });
  if (hasVerdict(card)) void takeShot(id, sent, port);
  return card;
}

function changeCard(id, change) {
  return changeBoard(BOARD, (board) => {
    const card = board.cards.find((c) => c.id === id && c.lab);
    if (!card) throw new Error(`No note ${id}`);
    change(card, card.marks[0]);
    return card;
  });
}

/** Picks the cards an agent is about to read, and notes that it read the new ones. They come back as they were. */
export function readCards(wanted) {
  const read = loadBoard(BOARD).cards.filter((c) => c.lab && wanted(c));
  const isNew = (c) => progressOf(c).state === "sent";
  if (read.some(isNew))
    changeBoard(BOARD, (board) => {
      for (const { id, log: steps } of read.filter(isNew)) {
        const card = board.cards.find((c) => c.id === id);
        // One that changed since isn't what the agent is reading.
        if (card && card.log?.at(-1).at === steps?.at(-1).at) log(card, "seen");
      }
    });
  return read;
}

/** The design changed after the user picked, so it goes back in the list. The old pick stays on its card. */
export const askAgain = (exp) =>
  changeBoard(BOARD, (board) => {
    const picks = board.cards.filter((c) => counts(c) && c.lab.exp === exp);
    if (!picks.length)
      throw new Error(`${exp} has no pick, so nothing hides it from the list`);
    for (const card of picks) card.again = now();
  });

/** An agent can't answer what it hasn't read. The user may have changed it a moment ago. */
function mustBeRead(card) {
  if (progressOf(card).state === "sent")
    throw new Error(
      `${card.id} is new or has changed. Read it with \`pnpm lab notes\` first`,
    );
}

/** An agent started on it. */
export const startNote = (id, reply) =>
  changeCard(id, (card) => {
    mustBeRead(card);
    if (!isOpen(card)) throw new Error(`${id} is already answered`);
    log(card, "working", { reply: text(reply, 2000) });
  });

/** An agent is done with a note. It shows on its version again until the user checks it. */
export const resolveNote = (id, reply) =>
  changeCard(id, (card, mark) => {
    mustBeRead(card);
    if (progressOf(card).state === "done")
      throw new Error(`The user already said ${id} is good`);
    const words = text(reply, 2000);
    if (mark)
      Object.assign(mark, { resolved: true, checked: false, reply: words });
    log(card, "ready", { reply: words });
  });

/** The user's answer to a resolved note: good, or open again with why. */
export const answerNote = ({ id, ok, text: why }) =>
  changeCard(id, (card, mark) => {
    const words = text(why, 2000);
    const { state, reply } = progressOf(card);
    if (state !== "ready") throw new Error("This one isn't ready to check");
    if (ok) log(card, "done", { reply });
    else log(card, "sent", { why: words });
    if (!mark) return;
    mark.checked = Boolean(ok);
    mark.resolved = Boolean(ok);
    if (ok) card.status = "approved";
    else if (words) mark.text += `\nStill open: ${words}`;
  });

/** Draws the page the phone sent, as it was, and pins the spot. The note is already saved if this fails. */
let shooting = Promise.resolve();
function takeShot(id, sent, port) {
  shooting = shooting
    .then(() => shoot(id, sent, port))
    .catch((e) => {
      console.error(`No screenshot for ${id}:`, e.message ?? e);
    });
  return shooting;
}

async function shoot(id, { html, width, height, ...spot }, port) {
  if (typeof html !== "string") return;
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: {
        width: Math.min(1600, Math.max(200, Math.round(width) || 412)),
        height: Math.min(2400, Math.max(200, Math.round(height) || 892)),
      },
      deviceScaleFactor: 2,
      // It came from a browser, so it's only markup here.
      javaScriptEnabled: false,
    });
    const page = await context.newPage();
    const origin = `http://127.0.0.1:${port}`;
    let shown = false;
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      // Once only, so the markup can't put itself in a frame.
      if (url.href === `${origin}/lab/shot` && !shown) {
        shown = true;
        return route.fulfill({ body: html, contentType: "text/html" });
      }
      return url.origin === origin && route.request().method() === "GET"
        ? route.continue()
        : route.abort();
    });
    await page.goto(`${origin}/lab/shot`);
    await page.evaluate(
      async ({ left, top }) => {
        await document.fonts.ready;
        for (const el of document.querySelectorAll("[data-scroll]")) {
          const [sx, sy] = el.dataset.scroll.split(",").map(Number);
          el.scrollTo({ left: sx, top: sy, behavior: "instant" });
        }
        if (left === undefined) return;
        const pin = document.createElement("div");
        pin.style.cssText = `position:fixed;left:${left * 100}%;top:${top * 100}%;width:26px;height:26px;margin:-16px;border:3px solid #e5006d;outline:2px solid #fff;border-radius:50%;z-index:2147483647`;
        document.body.append(pin);
      },
      spot.x === undefined ? {} : { left: share(spot.x), top: share(spot.y) },
    );
    const name = `${id}-${Date.now().toString(36)}.png`;
    const file = join(dirname(BOARD), "assets", name);
    mkdirSync(dirname(file), { recursive: true });
    await page.screenshot({ path: file });
    changeBoard(BOARD, (board) => {
      const card = board.cards.find((c) => c.id === id);
      if (card) card.asset = `assets/${name}`;
    });
  } finally {
    await browser.close();
  }
}
