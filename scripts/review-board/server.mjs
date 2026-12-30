#!/usr/bin/env node
// Local HTTP server for lite's spatial review board.
// Usage:
//   node scripts/review-board/server.mjs [--port 4173] [--host 127.0.0.1] [--board .review-board/board.json]

import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const HTML_PATH = join(HERE, "board.html");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function parseArgs(argv) {
  const args = {
    port: 4173,
    host: "127.0.0.1",
    board: join(ROOT, ".review-board/board.json"),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--port") args.port = Number(argv[++i]);
    else if (a === "--host") args.host = argv[++i];
    else if (a === "--board") args.board = resolve(argv[++i]);
  }
  return args;
}

function readBoard(boardPath) {
  if (!existsSync(boardPath)) {
    return {
      title: "lite Review Board",
      updatedAt: new Date().toISOString(),
      cards: [],
    };
  }
  return JSON.parse(readFileSync(boardPath, "utf8"));
}

function writeBoard(boardPath, board) {
  board.updatedAt = new Date().toISOString();
  mkdirSync(dirname(boardPath), { recursive: true });
  writeFileSync(boardPath, `${JSON.stringify(board, null, 2)}\n`);
}

function readJsonBody(req) {
  return new Promise((resolvePromise, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 2_000_000) reject(new Error("Payload too large"));
    });
    req.on("end", () => {
      try {
        resolvePromise(data ? JSON.parse(data) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function serveMedia(req, res, filePath) {
  const stat = statSync(filePath);
  const type =
    MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    const start = match ? Number(match[1]) : 0;
    const end = match?.[2] ? Number(match[2]) : stat.size - 1;
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      "Content-Type": type,
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Content-Type": type,
  });
  createReadStream(filePath).pipe(res);
}

const args = parseArgs(process.argv.slice(2));
const boardDir = dirname(args.board);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${args.host}:${args.port}`);
    const pathname = decodeURIComponent(url.pathname);

    if (
      req.method === "GET" &&
      (pathname === "/" || pathname === "/index.html")
    ) {
      res.writeHead(200, { "Content-Type": MIME[".html"] });
      res.end(readFileSync(HTML_PATH, "utf8"));
      return;
    }

    if (req.method === "GET" && pathname === "/api/board") {
      res.writeHead(200, { "Content-Type": MIME[".json"] });
      res.end(JSON.stringify(readBoard(args.board)));
      return;
    }

    if (req.method === "POST" && pathname === "/api/board") {
      const next = await readJsonBody(req);
      writeBoard(args.board, next);
      res.writeHead(200, { "Content-Type": MIME[".json"] });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/assets/")) {
      const rel = normalize(pathname.slice(1));
      if (rel.includes("..")) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      const file = join(boardDir, rel);
      if (!existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      serveMedia(req, res, file);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  } catch (err) {
    res.writeHead(500, { "Content-Type": MIME[".json"] });
    res.end(JSON.stringify({ error: String(err) }));
  }
});

server.listen(args.port, args.host, () => {
  console.log(
    `lite Review Board listening at http://${args.host}:${args.port} (board: ${args.board})`,
  );
});
