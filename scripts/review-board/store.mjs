// Reads and writes a review board's JSON file. The board's CLI and the UI lab's notes share it.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

export function loadBoard(boardPath) {
  if (!existsSync(boardPath)) {
    return {
      title: "lite Review Board",
      updatedAt: new Date().toISOString(),
      cards: [],
    };
  }
  return JSON.parse(readFileSync(boardPath, "utf8"));
}

export function saveBoard(boardPath, board) {
  board.updatedAt = new Date().toISOString();
  mkdirSync(dirname(boardPath), { recursive: true });
  // A crash halfway through a write must not lose the board.
  const half = `${boardPath}.${process.pid}`;
  writeFileSync(half, `${JSON.stringify(board, null, 2)}\n`);
  renameSync(half, boardPath);
}

/** Loads the board, lets `change` edit it, and saves it, with every other writer waiting. */
export function changeBoard(boardPath, change) {
  mkdirSync(dirname(boardPath), { recursive: true });
  const lock = `${boardPath}.lock`;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      // A change takes milliseconds, so the owner of an old lock died. Only that one goes, not a newer one.
      const made = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (made && Date.now() - made > 5000)
        rmSync(lock, { recursive: true, force: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    const board = loadBoard(boardPath);
    const result = change(board);
    saveBoard(boardPath, board);
    return result;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function mediaKind(filePath) {
  const ext = extname(filePath).toLowerCase();
  if ([".mp4", ".webm", ".mov"].includes(ext)) return "video";
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(ext)) {
    return "image";
  }
  return "file";
}

function nextId(board, prefix = "c") {
  const n = board.cards.length + 1;
  return `${prefix}${String(n).padStart(3, "0")}`;
}

function computePosition(board, group, parentId) {
  const CARD_W = 360;
  const GAP_X = 64;
  const ROW_H = 440;
  if (parentId) {
    const parent = board.cards.find((c) => c.id === parentId);
    if (parent) {
      const siblings = board.cards.filter((c) => c.parentId === parentId);
      return {
        x: parent.x + CARD_W + GAP_X,
        y: parent.y + siblings.length * 320,
      };
    }
  }
  const groups = [...new Set(board.cards.map((c) => c.group || "default"))];
  const groupIdx = groups.includes(group)
    ? groups.indexOf(group)
    : groups.length;
  const inGroup = board.cards.filter((c) => (c.group || "default") === group);
  return {
    x: 80 + inGroup.length * (CARD_W + GAP_X),
    y: 80 + groupIdx * ROW_H,
  };
}

function stageAsset(boardPath, srcFile, id) {
  const abs = resolve(srcFile);
  if (!existsSync(abs)) throw new Error(`File not found: ${abs}`);
  const assetsDir = join(dirname(boardPath), "assets");
  mkdirSync(assetsDir, { recursive: true });
  const filename = `${id}-${basename(abs).replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  const dest = join(assetsDir, filename);
  copyFileSync(abs, dest);
  return `assets/${filename}`;
}

export function addCard(boardPath, board, opts) {
  const id = opts.id || nextId(board);
  const group = opts.group || "default";
  const pos =
    opts.x !== undefined && opts.y !== undefined
      ? { x: Number(opts.x), y: Number(opts.y) }
      : computePosition(board, group, opts.parent || null);
  const asset = opts.file ? stageAsset(boardPath, opts.file, id) : null;
  const card = {
    id,
    title: opts.title || basename(opts.file ?? id),
    group,
    parentId: opts.parent || null,
    kind: opts.file ? mediaKind(opts.file) : "image",
    asset,
    sourcePath: opts.file ? resolve(opts.file) : null,
    note: opts.note || "",
    status: opts.status || "new",
    x: pos.x,
    y: pos.y,
    createdAt: new Date().toISOString(),
    marks: [],
  };
  board.cards.push(card);
  return card;
}
