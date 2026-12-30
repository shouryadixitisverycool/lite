#!/usr/bin/env node
// Agent & human CLI for lite's local spatial review board (.review-board/board.json).
//
// Commands:
//   node scripts/review-board/cli.mjs init [--board <path>]
//   node scripts/review-board/cli.mjs add --file <media> --title <title> [--group <g>] [--parent <id>] [--note <note>] [--status new]
//   node scripts/review-board/cli.mjs import-drive --run <out/run.json> [--group <g>]
//   node scripts/review-board/cli.mjs mark --id <cardId> --text <comment> [--time <sec>] [--x <0..1> --y <0..1>] [--author human|agent]
//   node scripts/review-board/cli.mjs status --id <cardId> --status <new|approved|rejected|needs-work>
//   node scripts/review-board/cli.mjs marks [--unresolved]
//   node scripts/review-board/cli.mjs list

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addCard, loadBoard, saveBoard } from "./store.mjs";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const DEFAULT_BOARD = join(ROOT, ".review-board/board.json");

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    }
  }
  return { cmd, flags };
}

function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const boardPath = resolve(flags.board || DEFAULT_BOARD);

  if (!cmd || cmd === "help" || flags.help) {
    console.log(
      "Usage: node scripts/review-board/cli.mjs <init|add|import-drive|mark|status|marks|list> [flags]",
    );
    return;
  }

  const board = loadBoard(boardPath);

  if (cmd === "init") {
    if (flags.title) board.title = flags.title;
    saveBoard(boardPath, board);
    console.log(`Initialized board at ${boardPath}`);
    return;
  }

  if (cmd === "add") {
    if (!flags.file) throw new Error("add requires --file <path>");
    const card = addCard(boardPath, board, flags);
    saveBoard(boardPath, board);
    console.log(JSON.stringify(card, null, 2));
    return;
  }

  if (cmd === "import-drive") {
    if (!flags.run) throw new Error("import-drive requires --run <run.json>");
    const run = JSON.parse(readFileSync(resolve(flags.run), "utf8"));
    const group = flags.group || run.name || "drive";
    const added = [];
    let parentId = null;

    if (run.contactSheet && existsSync(run.contactSheet)) {
      const sheetCard = addCard(boardPath, board, {
        file: run.contactSheet,
        title: `${run.name} — contact sheet`,
        group,
        note: `Driver status: ${run.status} (${run.shots?.length ?? 0} shots, ${run.clips?.length ?? 0} clips, ${run.reports?.length ?? 0} reports)`,
        status: run.status === "CLEAN" ? "new" : "needs-work",
      });
      parentId = sheetCard.id;
      added.push(sheetCard.id);
    }

    for (const clip of run.clips ?? []) {
      if (clip.mp4 && existsSync(clip.mp4)) {
        const c = addCard(boardPath, board, {
          file: clip.mp4,
          title: `${clip.name} (${clip.frames}f @ ${clip.fps}fps)`,
          group,
          parent: parentId,
          note: clip.gif ? `Also exported GIF: ${clip.gif}` : "",
        });
        added.push(c.id);
      }
    }

    saveBoard(boardPath, board);
    console.log(
      `Imported ${added.length} cards (${added.join(", ")}) into ${boardPath}`,
    );
    return;
  }

  if (cmd === "mark") {
    if (!flags.id || !flags.text) {
      throw new Error("mark requires --id <cardId> --text <comment>");
    }
    const card = board.cards.find((c) => c.id === flags.id);
    if (!card) throw new Error(`Card not found: ${flags.id}`);
    const mark = {
      id: `m${Date.now().toString(36)}`,
      text: flags.text,
      author: flags.author || "human",
      time: flags.time !== undefined ? Number(flags.time) : null,
      x: flags.x !== undefined ? Number(flags.x) : null,
      y: flags.y !== undefined ? Number(flags.y) : null,
      resolved: false,
      createdAt: new Date().toISOString(),
    };
    card.marks.push(mark);
    if (card.status === "new") card.status = "needs-work";
    saveBoard(boardPath, board);
    console.log(JSON.stringify(mark, null, 2));
    return;
  }

  if (cmd === "status") {
    if (!flags.id || !flags.status) {
      throw new Error(
        "status requires --id <cardId> --status <new|approved|rejected|needs-work>",
      );
    }
    const card = board.cards.find((c) => c.id === flags.id);
    if (!card) throw new Error(`Card not found: ${flags.id}`);
    card.status = flags.status;
    saveBoard(boardPath, board);
    console.log(`${card.id} -> ${card.status}`);
    return;
  }

  if (cmd === "marks") {
    const out = [];
    for (const card of board.cards) {
      for (const m of card.marks ?? []) {
        if (flags.unresolved && m.resolved) continue;
        out.push({
          cardId: card.id,
          cardTitle: card.title,
          group: card.group,
          ...m,
        });
      }
    }
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "list") {
    for (const c of board.cards) {
      const openMarks = (c.marks ?? []).filter((m) => !m.resolved).length;
      console.log(
        `${c.id} [${c.status}] (${c.group}) ${c.title}${c.parentId ? ` <- ${c.parentId}` : ""} | marks:${openMarks}`,
      );
    }
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main();
