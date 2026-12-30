#!/usr/bin/env node
// Serves the UI lab: its page and notes under /lab/, and everything else from this checkout's Metro.
//   node scripts/lab/server.mjs --port 8440 [--name home]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createNetServer } from "node:net";
import { basename, join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { gzip } from "node:zlib";
import { loadBoard } from "../review-board/store.mjs";
import { BOARD, HOME, ROOT, readExperiments, readLabs } from "./labs.mjs";
import { addNote, answerNote, setVerdict } from "./notes.mjs";
import { DEFAULT_NOW, SWITCHES } from "./switches.mjs";

const { values: args } = parseArgs({
  options: {
    port: { type: "string", default: "8440" },
    name: { type: "string", default: "local" },
  },
});
const port = Number(args.port);
const HERE = join(ROOT, "scripts/lab");
const zip = promisify(gzip);

const freePort = () =>
  new Promise((done) => {
    const probe = createNetServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address();
      probe.close(() => done(free));
    });
  });

const metroPort = await freePort();
const metro = spawn(
  join(ROOT, "apps/mobile/node_modules/.bin/expo"),
  [
    "start",
    "--port",
    String(metroPort),
    "--host",
    "localhost",
    "--max-workers",
    "4",
  ],
  {
    cwd: join(ROOT, "apps/mobile"),
    stdio: ["ignore", "inherit", "inherit"],
    // With CI set, Metro doesn't watch files.
    env: { ...process.env, CI: "", EXPO_NO_TELEMETRY: "1", EXPO_OFFLINE: "1" },
  },
);
// systemd starts both again.
metro.on("exit", (code) => {
  console.error(`Metro stopped (${code})`);
  process.exit(1);
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    metro.removeAllListeners("exit");
    metro.kill();
    process.exit(0);
  });

/** Expo's dev server refuses a host or origin it doesn't know. */
const toMetro = (req) => ({
  host: "127.0.0.1",
  port: metroPort,
  method: req.method,
  path: req.url,
  headers: {
    ...req.headers,
    host: `localhost:${metroPort}`,
    ...(req.headers.origin && { origin: `http://localhost:${metroPort}` }),
    "accept-encoding": "identity",
  },
});

/** The last few answers, zipped, so the 9 MB bundle is zipped once per change. */
const zipped = new Map();
async function sendCached(req, res, body, headers) {
  const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
  const head = {
    "content-type": headers["content-type"] ?? "application/octet-stream",
    // Ask every time, and get 304 when nothing changed.
    "cache-control": "no-cache",
    vary: "accept-encoding",
    etag,
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, head).end();
    return;
  }
  if (
    !/\bgzip\b/.test(req.headers["accept-encoding"] ?? "") ||
    body.length < 1000
  ) {
    res.writeHead(200, head).end(body);
    return;
  }
  if (!zipped.has(etag)) {
    zipped.set(etag, zip(body, { level: 5 }));
    if (zipped.size > 12) zipped.delete(zipped.keys().next().value);
  }
  const small = await zipped.get(etag);
  res.writeHead(200, { ...head, "content-encoding": "gzip" }).end(small);
}

function proxy(req, res) {
  const up = request(toMetro(req), (from) => {
    if (req.method !== "GET" || from.statusCode !== 200) {
      res.writeHead(from.statusCode, from.headers);
      from.pipe(res);
      return;
    }
    const chunks = [];
    from.on("data", (chunk) => chunks.push(chunk));
    from.on("end", () => {
      let body = Buffer.concat(chunks);
      // The app's page, but started by the lab's entry.
      if (from.headers["content-type"]?.startsWith("text/html"))
        body = Buffer.from(
          body
            .toString()
            .replace(
              /\/[^"]*?expo-router\/entry\.bundle/,
              "/apps/mobile/lab/entry.bundle",
            ),
        );
      sendCached(req, res, body, from.headers).catch(() => res.destroy());
    });
  });
  up.on("error", () => {
    // Metro takes a few seconds to start.
    res.writeHead(503, { "content-type": "text/html", "retry-after": "2" });
    res.end('<meta http-equiv="refresh" content="2">Starting the app...');
  });
  req.pipe(up);
}

async function readJson(req) {
  // Another site's page can't send this type without asking first, and nothing here says yes.
  if (!req.headers["content-type"]?.startsWith("application/json"))
    throw new Error("Send JSON");
  req.setEncoding("utf8"); // Or a character split over two chunks breaks.
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 30_000_000) throw new Error("Too large");
  }
  return JSON.parse(text);
}

const FILES = {
  "/lab/": ["page.html", "text/html; charset=utf-8"],
  "/lab/page.mjs": ["page.mjs", "text/javascript"],
};

async function answerLab(req, res, url) {
  const json = (value, status = 200) =>
    res
      .writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      })
      .end(JSON.stringify(value));
  const { pathname } = url;
  if (req.method === "GET" && FILES[pathname]) {
    const [file, type] = FILES[pathname];
    return sendCached(req, res, readFileSync(join(HERE, file)), {
      "content-type": type,
    });
  }
  if (req.method === "GET" && pathname === "/lab/api/state") {
    const others = readLabs().filter((lab) => lab.name !== args.name);
    return json({
      name: args.name,
      now: DEFAULT_NOW,
      switches: SWITCHES,
      experiments: await readExperiments(ROOT),
      cards: loadBoard(BOARD).cards.filter((card) => card.lab),
      others: await Promise.all(
        others.map(async ({ name, url: at, dir }) => ({
          name,
          url: at,
          experiments: (await readExperiments(dir)).map(({ id, title }) => ({
            id,
            title,
          })),
        })),
      ),
    });
  }
  if (req.method === "GET" && pathname.startsWith("/lab/assets/")) {
    const file = join(HOME, "assets", basename(pathname));
    if (!existsSync(file)) return json({ error: "No such file" }, 404);
    res.writeHead(200, {
      "content-type": "image/png",
      "cache-control": "max-age=31536000",
    });
    return createReadStream(file).pipe(res);
  }
  if (req.method === "POST" && pathname === "/lab/api/notes")
    return json(addNote(await readJson(req), args.name, port));
  if (req.method === "POST" && pathname === "/lab/api/verdict")
    return json(setVerdict(await readJson(req), args.name, port));
  if (req.method === "POST" && pathname === "/lab/api/answer")
    return json(answerNote(await readJson(req)));
  return json({ error: "No such page" }, 404);
}

/** Only this lab's own names, so another site can't point its name at this machine and read the lab. */
const isOurs = (host = "") => {
  const name = host.replace(/:\d+$/, "");
  return (
    ["localhost", "127.0.0.1"].includes(name) ||
    readLabs().some((lab) => new URL(lab.url).hostname === name)
  );
};

const server = createServer((req, res) => {
  const url = URL.parse(req.url, "http://lab");
  if (!url || !isOurs(req.headers.host)) {
    res.writeHead(400).end();
    return;
  }
  if (url.pathname.startsWith("/lab/")) {
    answerLab(req, res, url).catch((e) => {
      console.error(e);
      if (res.headersSent) return res.destroy();
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(e.message ?? e) }));
    });
    return;
  }
  // The bare link is the lab. The app has "/" too, but inside a frame or with its switches in the link.
  const opened = req.headers["sec-fetch-dest"] !== "iframe";
  if (
    url.pathname === "/lab" ||
    (url.pathname === "/" && opened && !url.searchParams.has("exp"))
  ) {
    res.writeHead(302, { location: `/lab/${url.search}` }).end();
    return;
  }
  // The lab only reads from Metro, apart from the file names in its error screens. Metro can also open things on
  // this machine, and nobody on the tailnet should make it do that.
  const allowed =
    req.method === "GET" ||
    req.method === "HEAD" ||
    url.pathname === "/symbolicate";
  if (!allowed || url.pathname.startsWith("/open-")) {
    res.writeHead(403).end();
    return;
  }
  proxy(req, res);
});

// Fast Refresh talks over a web socket.
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  // `toMetro` hides where the page came from, so check here that it's the lab's own.
  if (
    !isOurs(req.headers.host) ||
    !req.headers.origin?.endsWith(`://${req.headers.host}`)
  )
    return socket.destroy();
  const up = request(toMetro(req));
  up.on("upgrade", (from, upSocket, upHead) => {
    const lines = Object.entries(from.headers).map(([k, v]) => `${k}: ${v}`);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\n${lines.join("\r\n")}\r\n\r\n`,
    );
    if (upHead.length) socket.write(upHead);
    if (head.length) upSocket.write(head);
    upSocket.pipe(socket).pipe(upSocket);
    upSocket.on("error", () => socket.destroy());
    socket.on("close", () => upSocket.destroy());
  });
  up.on("response", () => socket.destroy());
  up.on("error", () => socket.destroy());
  up.end();
});

/** Builds the bundle now, so the first person to open the link doesn't wait for it. */
async function warmUp() {
  const own = `http://127.0.0.1:${port}`;
  for (;;) {
    const page = await fetch(`${own}/?exp=`).then((r) => r.text());
    const [script] =
      page.match(/\/apps\/mobile\/lab\/entry\.bundle[^"]*/) ?? [];
    if (script)
      return (await fetch(own + script.replaceAll("&amp;", "&"))).arrayBuffer();
    await new Promise((r) => setTimeout(r, 500));
  }
}

server.listen(port, "127.0.0.1", () => {
  console.log(`UI lab "${args.name}" at http://127.0.0.1:${port}/lab/`);
  warmUp().catch(console.error);
});
