#!/usr/bin/env node
// Serves the UI lab: its page and notes under /lab/, and everything else from this checkout's Metro.
//   node scripts/lab/server.mjs --port 8440 [--name home]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, watch } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createNetServer } from "node:net";
import { basename, join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { gzip } from "node:zlib";
import { loadBoard } from "../review-board/store.mjs";
import { codeBefore } from "./before.mjs";
import {
  BOARD,
  HOME,
  isExample,
  LABS,
  ROOT,
  readExperiments,
  readLabs,
} from "./labs.mjs";
import {
  addNote,
  answerNote,
  pickedIn,
  progressOf,
  setVerdict,
} from "./notes.mjs";
import { DEFAULT_NOW, SWITCHES } from "./switches.mjs";
import { makeWaker } from "./wake.mjs";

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

/** Every open page, to tell about news. */
const pages = new Set();
let telling;
const tellPages = () => {
  clearTimeout(telling);
  telling = setTimeout(() => {
    for (const page of pages) page.write("data: news\n\n");
  }, 50);
};
// Phones and proxies drop a line that stays silent, and the page notices when these stop.
setInterval(() => {
  for (const page of pages) page.write("data: beat\n\n");
}, 10_000);

const waker = makeWaker(args.name, tellPages);
const EXPERIMENTS = join(ROOT, "apps/mobile/lab/experiments");
mkdirSync(EXPERIMENTS, { recursive: true });
watch(HOME, (_, file) => {
  if (file !== basename(BOARD)) return; // The board's lock comes and goes too.
  tellPages();
  void waker.poke();
});
watch(LABS, tellPages);
watch(EXPERIMENTS, { recursive: true }, tellPages);
void waker.poke(); // For notes from while this was down.

// Metro sees files that are there when it starts at once, and later ones after a moment.
for (const { versions, before } of await readExperiments(ROOT))
  if (versions.includes("before"))
    try {
      codeBefore(before);
    } catch (e) {
      console.error("No code from before the change:", e.message);
    }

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

/** Metro's option for the app as it was before a change, or nothing. */
async function beforeOption({ searchParams }) {
  if (searchParams.get("v") !== "before") return "";
  const id = searchParams.get("exp");
  const experiment = (await readExperiments(ROOT)).find((e) => e.id === id);
  const { name, isNew } = codeBefore(experiment?.before);
  if (isNew) await new Promise((r) => setTimeout(r, 3000));
  return `resolver.before=${name}&`;
}

/** How long a file waits for Metro. It starts in seconds, and in a minute or two when the machine is busy. */
const METRO_WAIT_MS = 180_000;

function proxy(req, res, option, since = Date.now()) {
  const up = request(toMetro(req), (from) => {
    // Half a file would be kept as a whole one.
    from.on("error", () => res.destroy());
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
              /\/[^"]*?expo-router\/entry\.bundle\?/,
              `/apps/mobile/lab/entry.bundle?${option}`,
            ),
        );
      sendCached(req, res, body, from.headers).catch(() => res.destroy());
    });
  });
  up.on("error", () => {
    if (res.headersSent || res.destroyed) return res.destroy();
    // A page says that it's starting. The app's code, its database and its pictures have nowhere to say it, and break
    // on an error, so they wait.
    if (
      req.method === "GET" &&
      !/^i?frame$|^document$/.test(req.headers["sec-fetch-dest"] ?? "") &&
      Date.now() - since < METRO_WAIT_MS
    ) {
      setTimeout(() => {
        if (!res.destroyed) proxy(req, res, option, since);
      }, 500);
      return;
    }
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

/** Only for what's in this lab. The names go into an id, and that into a message to the agent. */
async function known(sent) {
  const all = await readExperiments(ROOT);
  if (!all.find((e) => e.id === sent.exp)?.versions.includes(sent.v))
    throw new Error("This lab doesn't have that version any more");
  return sent;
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
    const labs = readLabs();
    const others = labs.filter((lab) => lab.name !== args.name);
    const cards = loadBoard(BOARD).cards.filter((card) => card.lab);
    const picked = pickedIn(cards);
    return json({
      name: args.name,
      now: DEFAULT_NOW,
      switches: SWITCHES,
      experiments: (await readExperiments(ROOT)).map((e) => ({
        ...e,
        example: isExample(e),
        picked: Boolean(e.picked) || picked.has(e.id),
      })),
      cards: cards.map((card) => ({ ...card, progress: progressOf(card) })),
      // Why new notes haven't reached the agent, if they haven't.
      held: waker.problem(),
      others: await Promise.all(
        others.map(async ({ name, url: at, dir, agent }) => ({
          name,
          url: at,
          hasAgent: Boolean(agent),
          experiments: (await readExperiments(dir))
            .filter((e) => !isExample(e))
            .map(({ id, title, whatsNew, versions, picked: marked }) => ({
              id,
              title,
              whatsNew,
              versions,
              picked: Boolean(marked) || picked.has(id),
            })),
        })),
      ),
    });
  }
  if (req.method === "GET" && pathname === "/lab/api/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
    });
    res.write("data: news\n\n");
    pages.add(res);
    res.on("close", () => pages.delete(res));
    return;
  }
  if (req.method === "POST" && pathname === "/lab/api/notes")
    return json(addNote(await known(await readJson(req)), args.name, port));
  if (req.method === "POST" && pathname === "/lab/api/verdict")
    return json(setVerdict(await known(await readJson(req)), args.name, port));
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
  // Metro reads "//open-x" as "/open-x", and URL.parse as a host.
  if (!url || req.url.startsWith("//") || !isOurs(req.headers.host)) {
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
  if (!allowed || /^\/(open|%6f|%4f)/i.test(url.pathname)) {
    res.writeHead(403).end();
    return;
  }
  beforeOption(url)
    .then((option) => proxy(req, res, option))
    .catch((e) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(`There's no code from before this change. ${e.message}`);
    });
});

// Fast Refresh talks over a web socket.
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  // Metro also has sockets for debuggers. The page needs Fast Refresh and its messages.
  if (!/^\/(hot|message)(\?|$)/.test(req.url)) return socket.destroy();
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

/** Builds the app now, so the first person to open the link doesn't wait for it. */
async function warmUp(query) {
  const own = `http://127.0.0.1:${port}`;
  for (;;) {
    const page = await fetch(`${own}/?${query}`).then((r) => r.text());
    if (page.startsWith("There's no code")) return;
    const [script] =
      page.match(/\/apps\/mobile\/lab\/entry\.bundle[^"]*/) ?? [];
    if (script)
      return (await fetch(own + script.replaceAll("&amp;", "&"))).arrayBuffer();
    await new Promise((r) => setTimeout(r, 500));
  }
}

server.listen(port, "127.0.0.1", () => {
  console.log(`UI lab "${args.name}" at http://127.0.0.1:${port}/lab/`);
  warmUp("exp=")
    .then(() => readExperiments(ROOT))
    .then(async (all) => {
      for (const { id, versions } of all)
        if (versions.includes("before")) await warmUp(`exp=${id}&v=before`);
    })
    .catch(console.error);
});
