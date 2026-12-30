// The lab's notes, kept as cards on a review board. A note is a card with one mark, and a verdict is a card with none.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { addCard, changeBoard } from "../review-board/store.mjs";
import { BOARD, loadPlaywright } from "./labs.mjs";

const text = (value, max) =>
  String(value ?? "")
    .trim()
    .slice(0, max);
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
    added.marks.push({
      id: added.id,
      text: note,
      author: "human",
      time: null,
      x: share(sent.x),
      y: share(sent.y),
      resolved: false,
      createdAt: new Date().toISOString(),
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
        if (c.lab?.exp === where.exp && !c.marks.length)
          c.pick = c.id === id && Boolean(sent.pick);
    return mine;
  });
  void takeShot(id, sent, port);
  return card;
}

function changeMark(id, change) {
  return changeBoard(BOARD, (board) => {
    const card = board.cards.find((c) => c.id === id && c.marks.length > 0);
    if (!card) throw new Error(`No note ${id}`);
    change(card.marks[0], card);
    return card;
  });
}

/** An agent is done with a note. It shows on its version again until the user checks it. */
export const resolveNote = (id, reply) =>
  changeMark(id, (mark) => {
    mark.resolved = true;
    mark.checked = false;
    mark.reply = text(reply, 2000);
  });

/** The user's answer to a resolved note: good, or open again with why. */
export const answerNote = ({ id, ok, text: why }) =>
  changeMark(id, (mark, card) => {
    mark.checked = Boolean(ok);
    mark.resolved = Boolean(ok);
    if (ok) card.status = "approved";
    else if (text(why, 2000)) mark.text += `\nStill open: ${text(why, 2000)}`;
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

async function shoot(id, { html, width, height, x, y }, port) {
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
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.href === `${origin}/lab/shot`)
        return route.fulfill({ body: html, contentType: "text/html" });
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
      { left: x, top: y },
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
