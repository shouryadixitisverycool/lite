// The lab's page. On a phone it shows one version full screen, and its own controls stay in the strip where the
// status bar would be. On a laptop every version stands side by side. Each phone is a frame with the real app in it.
const $ = (id) => document.getElementById(id);
const wide = window.matchMedia("(min-width: 900px)").matches;
document.body.classList.toggle("wide", wide);

const load = async () => {
  const res = await fetch("/lab/api/state");
  if (!res.ok) throw new Error(`The lab answered ${res.status}`);
  return res.json();
};
let lab = await load();

/** How this browser likes to look at things. A cookie reaches every lab, since they differ only in their port. */
const LIKES = ["scheme", "theme", "text", "nav", "w"];
const cookie = (name) =>
  document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))?.[1] ?? "";
const setCookie = (name, value) => {
  // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store needs HTTPS, and localhost has none.
  document.cookie = `${name}=${value}; path=/lab/; max-age=31536000; samesite=lax`;
};
const liked = () =>
  Object.fromEntries(
    [...new URLSearchParams(decodeURIComponent(cookie("labView")))].filter(
      ([key]) => LIKES.includes(key),
    ),
  );
const like = (key, value) =>
  setCookie(
    "labView",
    encodeURIComponent(new URLSearchParams({ ...liked(), [key]: value })),
  );

/** The settings that differ from what this browser likes, so they came with a link or a note. */
const borrowed = () => {
  const mine = liked();
  return LIKES.filter((key) => key in at && at[key] !== mine[key]);
};
/**
 * What the link says. It wins over what this browser likes. After a reload the address also has your own settings from
 * back then, and those don't count, because you may have changed them in another lab.
 */
const at = {
  ...liked(),
  ...Object.fromEntries(
    [...new URLSearchParams(window.location.search)].filter(
      ([key]) =>
        !LIKES.includes(key) ||
        (window.history.state?.borrowed?.includes(key) ?? true),
    ),
  ),
};
/** A picked one is still there for whoever has its link. */
const forReview = () => lab.experiments.filter((e) => !e.example && !e.picked);
const experiment = () =>
  lab.experiments.find((e) => e.id === at.exp) ?? forReview()[0];
const versions = () => experiment().versions;
const version = () => (versions().includes(at.v) ? at.v : "current");
/** A change to the screen itself, and not versions of it. */
const isChange = (e = experiment()) => e.versions.includes("before");
const nameOf = (v, e) =>
  v === "before"
    ? "Before"
    : v !== "current"
      ? v
      : e && isChange(e)
        ? "After"
        : "Current";
const aboutOf = (v) =>
  experiment().about[v] ??
  (v === "before"
    ? "The app without this change"
    : v !== "current"
      ? ""
      : isChange()
        ? "The app with this change"
        : "What the app has now");

/** The app's switches and the experiment's own, as `[key, { label, values }]`. */
const switches = () => [
  ...Object.entries(lab.switches),
  ...Object.entries(experiment().switches).map(([key, values]) => [
    key,
    { label: key, values: values.map((v) => [v, v]) },
  ]),
];
const chosen = (key, values) =>
  values.some(([value]) => value === at[key]) ||
  (key === "w" && /^\d{3,4}$/.test(at.w)) // A note keeps the width it was made at.
    ? at[key]
    : values[0][0];
/** The app's page to open. Notes on another page than the experiment's have it in their link. */
const pathOf = () =>
  /^\/(?![/\\])/.test(at.page) ? at.page : experiment().path;

/** Everything a version is shown with, defaults included, so an old note still opens the same after they change. */
function stateFor(v) {
  const state = { exp: experiment().id, v, now: at.now ?? lab.now };
  for (const [key, { values }] of switches()) state[key] = chosen(key, values);
  return state;
}
const linkFor = (state) => `/lab/?${new URLSearchParams(state)}`;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null));
  return node;
};
const button = (label, onclick, pressed) => {
  const node = el("button", { type: "button", onclick }, label);
  if (pressed !== undefined) node.setAttribute("aria-pressed", pressed);
  return node;
};
let toastTimer;
function toast(words) {
  $("toast").textContent = words;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $("toast").hidden = true;
  }, 4000);
}
async function post(path, body) {
  const res = await fetch(`/lab/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await res.json();
  if (!res.ok) throw new Error(answer.error);
  await refresh(); // It's saved. If this fails, the next news shows it.
  return answer;
}

// ---- Phones

/** One for each version shown: `{ v, column, box, frame, bar, head }`. */
let phones = [];
const app = (phone) => {
  // The browser's own error page is there when nothing answered, and nobody may look into that.
  try {
    return phone.frame.contentWindow?.lab;
  } catch {
    return undefined;
  }
};
/** What can't change while the app runs. */
const pageKey = ({ exp, data, text, now }) =>
  JSON.stringify([exp, data, text, now, pathOf()]);

function makePhone(v) {
  const frame = el("iframe", { title: "The app" });
  const bar = el("div", { className: "bar" });
  const box = el(
    "div",
    { className: "phone" },
    frame,
    bar,
    el("div", { className: "home" }),
  );
  const head = el("div", { className: "head" });
  const phone = {
    v,
    frame,
    bar,
    box,
    head,
    column: el("div", { className: "column" }, head, box),
  };
  frame.addEventListener("load", () => {
    clearTimeout(phone.again);
    if (phone.key && !app(phone)) {
      // The lab was starting again, so the app's page or its code didn't come. Ask again until they do.
      phone.again = setTimeout(() => {
        const { src } = frame;
        frame.src = src;
      }, 3000);
      return;
    }
    // The frame's own link is from when it opened, and a switch may have changed since.
    app(phone)?.set(sentTo(phone.v));
    watchSwipes(phone);
  });
  return phone;
}

function place(phone, state) {
  const room = wide ? window.innerHeight - 84 - 32 : window.innerHeight;
  const width =
    state.w === "fit" ? (wide ? 412 : window.innerWidth) : Number(state.w);
  const scale = Math.min(1, wide ? 1 : window.innerWidth / width);
  const height = wide ? Math.min(room, Math.round(width * 2.17)) : room / scale;
  Object.assign(phone.box.style, {
    width: `${width}px`,
    height: `${height}px`,
    transform: scale < 1 ? `scale(${scale})` : "",
  });
}

/** The app doesn't need to know the width. It sees it. */
const sentTo = (v) => {
  const { w, ...sent } = stateFor(v);
  return sent;
};

/** The app's page a phone is on, without the lab's own part of the link. */
function pathIn(phone) {
  const { pathname, search } = phone.frame.contentWindow.location;
  const query = new URLSearchParams(search);
  for (const key of [...Object.keys(stateFor(phone.v)), "seed"])
    query.delete(key);
  return pathname + (query.size ? `?${query}` : "");
}

function show(phone, v) {
  const state = stateFor(v);
  const key = pageKey(state);
  const before = v === "before";
  const samePage = phone.key === key;
  if (!samePage) phone.stay = null;
  else if (app(phone)?.ready && phone.before !== before)
    // Before and after are two builds of the app. Stay at the same place in both, to compare them.
    phone.stay = { path: pathIn(phone), scroll: topsOf(phone) };
  phone.v = v;
  place(phone, state);
  const sent = sentTo(v);
  if (samePage && phone.before === before && app(phone)) {
    app(phone).set(sent);
    return;
  }
  Object.assign(phone, { key, before });
  const path = phone.stay?.path ?? pathOf();
  const query = new URLSearchParams({ ...sent, seed: "lab" });
  // The old page still answers until then.
  phone.loaded = new Promise((done) => {
    phone.frame.addEventListener("load", done, { once: true });
  });
  phone.frame.src = `${path}${path.includes("?") ? "&" : "?"}${query}`;
  if (phone.stay) void scrollBack(phone, phone.stay.scroll);
}

function watchSwipes(phone) {
  const page = phone.frame.contentDocument;
  let from = null;
  const scrollsSideways = (node) => {
    for (let e = node; e; e = e.parentElement)
      if (
        e.scrollWidth > e.clientWidth + 1 &&
        /auto|scroll/.test(
          phone.frame.contentWindow.getComputedStyle(e).overflowX,
        )
      )
        return true;
    return false;
  };
  page.addEventListener(
    "touchstart",
    (e) => {
      const { clientX: x, clientY: y } = e.touches[0];
      // The edges are the phone's own back swipe. 3D and sideways lists use the drag themselves.
      const taken =
        e.touches.length > 1 ||
        x < 24 ||
        x > page.documentElement.clientWidth - 24 ||
        e.target.closest("canvas, input, textarea") ||
        scrollsSideways(e.target);
      from = taken ? null : { x, y, at: Date.now() };
    },
    { passive: true, capture: true },
  );
  page.addEventListener(
    "touchend",
    (e) => {
      if (!from) return;
      const dx = e.changedTouches[0].clientX - from.x;
      const dy = e.changedTouches[0].clientY - from.y;
      if (
        Math.abs(dx) > 60 &&
        Math.abs(dx) > 2 * Math.abs(dy) &&
        Date.now() - from.at < 700
      )
        flip(dx < 0 ? 1 : -1);
      from = null;
    },
    { passive: true, capture: true },
  );
  page.addEventListener("keydown", onKey);
}

function flip(by) {
  if (wide) return;
  const all = versions();
  go({ v: all[(all.indexOf(version()) + by + all.length) % all.length] });
}
function onKey(e) {
  if (e.target.closest?.("input, textarea")) return;
  if (e.key === "ArrowRight") flip(1);
  if (e.key === "ArrowLeft") flip(-1);
}
window.addEventListener("keydown", onKey);

// ---- Notes

const isNote = (card) => card.marks.length > 0;
const isHere = (card) => card.lab.exp === experiment()?.id;
const verdictOf = (v) =>
  lab.cards.find((c) => isHere(c) && c.lab.v === v && !isNote(c));
const isDone = (card) => card.progress.state === "done";

/** Everything on the page that can scroll, in the page's order. */
const scrollers = (phone) =>
  [...phone.frame.contentDocument.querySelectorAll("*")].filter(
    (e) => e.scrollHeight > e.clientHeight + 1,
  );

const topsOf = (phone) => scrollers(phone).map((e) => Math.round(e.scrollTop));

/** What a note or a verdict says about where it was made. Taken before the keyboard opens. */
function capture(phone, x = 0, y = 0) {
  const state = { ...stateFor(phone.v), w: String(phone.frame.clientWidth) };
  const path = pathIn(phone);
  const elsewhere = path !== experiment().path;
  return {
    exp: state.exp,
    v: phone.v,
    state,
    link: linkFor(elsewhere ? { ...state, page: path } : state),
    path,
    page: elsewhere ? path : "",
    width: phone.frame.clientWidth,
    height: phone.frame.clientHeight,
    scroll: topsOf(phone),
    x: x / phone.frame.clientWidth,
    y: y / phone.frame.clientHeight,
    near: app(phone)?.nearestTo(x, y),
    html: app(phone)?.snapshot(),
  };
}

function pinOn(phone, x, y) {
  phone.box.querySelector(".pin")?.remove();
  const pin = el("div", { className: "pin" });
  Object.assign(pin.style, { left: `${x * 100}%`, top: `${y * 100}%` });
  phone.box.append(pin);
}

const field = $("writer").querySelector("textarea");
/** What you're typing outlives a reload, and a visit to another lab. */
const TYPED = "labTyped";
const keepTyped = () => window.sessionStorage.setItem(TYPED, field.value);
field.value = window.sessionStorage.getItem(TYPED) ?? "";
field.addEventListener("input", keepTyped);
function clearTyped() {
  field.value = "";
  keepTyped();
}

let draft = null;
/** Set when there was news while you were writing. */
let late = false;
function stopWriting() {
  draft = null;
  $("writer").hidden = true;
  for (const node of document.querySelectorAll(".pin, .aim")) node.remove();
  if (late) void refresh();
}
function startNote(phone) {
  stopWriting();
  closeMenu();
  const aim = el("div", { className: "aim" }, el("span", {}, "Tap the spot"));
  aim.addEventListener("click", (e) => {
    // `offsetX` is in the frame's own pixels, also when the phone is scaled down.
    const { offsetX: x, offsetY: y } = e;
    aim.remove();
    draft = capture(phone, x, y);
    pinOn(phone, draft.x, draft.y);
    $("where").textContent = [
      `${experiment().title} ${nameOf(phone.v, experiment())}`,
      draft.near?.label,
    ]
      .filter(Boolean)
      .join(", ");
    $("writer").hidden = false;
    field.focus();
  });
  phone.box.append(aim);
}
$("cancel").onclick = () => {
  clearTyped();
  stopWriting();
};
$("writer").onsubmit = async (e) => {
  e.preventDefault();
  const save = $("writer").querySelector("[type=submit]");
  if (!draft || !field.value.trim() || save.disabled) return;
  save.disabled = true;
  try {
    await post("notes", { ...draft, text: field.value });
    clearTyped();
    stopWriting();
    toast("Sent. You can follow it under Your notes.");
  } catch (error) {
    toast(`Not sent. ${error.message}`); // What they typed stays.
  } finally {
    save.disabled = false;
  }
};
// The keyboard covers the bottom of the page, so the writer sits on top of it.
window.visualViewport?.addEventListener("resize", () => {
  const { height, offsetTop } = window.visualViewport;
  $("writer").style.bottom =
    `${Math.max(0, window.innerHeight - height - offsetTop)}px`;
});

/** Waits for a phone's page and puts every list back where it was. */
async function scrollBack(phone, scroll) {
  const { loaded } = phone;
  await loaded;
  for (let i = 0; i < 100 && !app(phone)?.ready; i++)
    await new Promise((r) => setTimeout(r, 100));
  const back = () => {
    const all = scrollers(phone);
    // The first notes only have the place of the longest list.
    const tops = Array.isArray(scroll)
      ? scroll
      : all.map((e) =>
          e === all.find((o) => o.scrollHeight - o.clientHeight >= scroll)
            ? scroll
            : 0,
        );
    return (
      tops.length > 0 &&
      tops.every((top, i) => {
        if (!top) return true;
        // `scrollTo` is React Native's own here, with other arguments.
        if (all[i]) all[i].scrollTop = top;
        return Math.abs((all[i]?.scrollTop ?? -9) - top) < 2;
      })
    );
  };
  // The list may still be filling, and a short one can't scroll that far yet.
  for (let i = 0; i < 30 && phone.loaded === loaded && !back(); i++)
    await new Promise((r) => setTimeout(r, 100));
}

/** Opens a note as it was made: its version, switches and scroll, with the pin on its spot. */
async function openNote(card) {
  closeMenu();
  for (const key of Object.keys(at)) delete at[key];
  const { state, v, path, page, scroll } = card.lab;
  const home = lab.experiments.find((e) => e.id === state.exp)?.path;
  // You may have moved on in the app since, so open the page again.
  for (const phone of phones) phone.key = null;
  // The first notes have no `page`.
  go({ ...state, v, page: page ?? (path === home ? "" : path) });
  const phone = phones.find((p) => p.v === v);
  if (!phone) return;
  await scrollBack(phone, scroll);
  const [mark] = card.marks;
  pinOn(phone, mark.x, mark.y);
  phone.box.scrollIntoView({ inline: "center" });
  toast(card.progress.reply || mark.text);
}

/** How to see a note: here, or in the lab that has its experiment. Null if none has. */
function wayTo(card) {
  const has = (e) => e.id === card.lab.exp && e.versions.includes(card.lab.v);
  if (lab.experiments.some(has)) return () => openNote(card);
  const other = lab.others.find((o) => o.experiments.some(has));
  return other
    ? () => {
        window.location.href = `${other.url}${card.lab.link}&note=${card.id}`;
      }
    : null;
}

// ---- What happened to a note, a like or a pick

const STATES = {
  sent: ["Sent", "Sent"],
  seen: ["Seen by the agent", "Seen"],
  working: ["Being worked on", "In work"],
  ready: ["Ready to check", "To check"],
  done: ["You said it's good", ""],
};
const HELD = {
  none: "No agent was told. This lab isn't linked to one, so tell your agent yourself.",
  unlinked:
    "No agent was told. The lab you left this on isn't linked to one, so tell your agent yourself.",
  over: "No agent was told. The lab you left this on has stopped, so tell an agent yourself.",
  gone: "No agent was told. The one that made this has been closed, so tell another agent yourself.",
  asking:
    "The agent is waiting for an answer in T3 Code. The lab tells it about this once you've answered.",
  unreachable: "The lab can't reach the agent right now. It keeps trying.",
  limit: "The agent got many messages this hour. It hears about this one soon.",
};

function timeOf(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], {
    ...(!today && { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Why no agent hears about a card, as a key of `HELD`. Another lab only says whether it has an agent. */
function heldFor({ lab: { worktree } }) {
  if (worktree === lab.name) return lab.held;
  const other = lab.others.find((o) => o.name === worktree);
  return !other ? "over" : other.hasAgent ? null : "unlinked";
}

function whatNext(card) {
  const { state, told, why } = card.progress;
  if (state !== "sent") return "";
  const again = why === undefined ? "" : "You said it isn't right yet. ";
  if (told?.busy)
    return `${again}The agent is busy. It gets this when it finishes what it's doing.`;
  if (told) return `${again}The agent got a message about it.`;
  if (!card.log) return again;
  const held = HELD[heldFor(card)];
  if (held) return again + held;
  return card.lab.worktree === lab.name
    ? `${again}Telling the agent now.`
    : again;
}

function progressRows(card) {
  const { state, at: when, reply } = card.progress;
  const next = whatNext(card);
  const answer = (ok) => async () => {
    const why = ok ? "" : window.prompt("What's still wrong?");
    if (why === null) return;
    await post("answer", { id: card.id, ok, text: why }).catch((e) =>
      toast(e.message),
    );
  };
  return [
    el(
      "p",
      { className: `state ${state}` },
      el("b", {}, STATES[state][0]),
      ` ${timeOf(when)}`,
    ),
    next ? el("p", { className: "quiet" }, next) : null,
    reply ? el("p", { className: "reply" }, `Agent: ${reply}`) : null,
    state === "ready"
      ? el(
          "div",
          { className: "row" },
          button("Looks good", answer(true)),
          button("Not yet", answer(false)),
        )
      : null,
  ].filter(Boolean);
}

function noteRow(card) {
  const show = wayTo(card);
  const place = isHere(card)
    ? `On ${nameOf(card.lab.v, experiment())}`
    : `On ${[...lab.experiments, ...lab.others.flatMap((o) => o.experiments)].find((e) => e.id === card.lab.exp)?.title ?? card.lab.exp}`;
  return el(
    "div",
    { className: "note" },
    el("p", {}, card.marks[0].text),
    ...progressRows(card),
    el(
      "div",
      { className: "row" },
      show ? button("Show me", show) : null,
      el("span", { className: "quiet" }, place),
    ),
  );
}

// ---- Controls

/** An agent can ask for a new look at something you picked. Then that pick is over. */
const isPick = (card) => Boolean(card?.pick && !card.again);

function verdictButtons(phone) {
  const card = verdictOf(phone.v);
  const send = (change) => async () => {
    try {
      const { x, y, ...where } = capture(phone);
      await post("verdict", { ...where, ...change });
    } catch (e) {
      toast(`Not sent. ${e.message}`);
    }
  };
  const status = (value) =>
    send({ status: card?.status === value ? "new" : value });
  return el(
    "div",
    { className: "row" },
    button("Like", status("approved"), card?.status === "approved"),
    button("Dislike", status("rejected"), card?.status === "rejected"),
    button("Pick this one", send({ pick: !isPick(card) }), isPick(card)),
  );
}

/** Whether a like, a dislike or a pick is still there, and not taken back. */
const hasSay = (card) =>
  isPick(card) || ["approved", "rejected"].includes(card.status);

/** "You picked A", how far that has come, and what happens next. */
function verdictRows(v) {
  const card = verdictOf(v);
  const feeling = { approved: "like", rejected: "don't like" }[card?.status];
  const name = nameOf(v, experiment());
  if (card?.pick && card.again)
    return [
      el(
        "p",
        {},
        el("b", {}, `You picked ${name} before this changed.`),
        " Have another look and pick again.",
      ),
    ];
  if (!card?.pick && !feeling) return [];
  const next = isChange()
    ? { current: "keeps this change", before: "takes this change out" }[v]
    : v === "current"
      ? "leaves the screen as it is"
      : `builds ${name} into the app`;
  const { state, told } = card.progress;
  const unheard =
    state === "sent" &&
    !told &&
    ["none", "unlinked", "gone", "over"].includes(heldFor(card));
  const isOver = unheard || ["ready", "done"].includes(state);
  return [
    el(
      "p",
      {},
      el(
        "b",
        {},
        card.pick ? `You picked ${name}.` : `You ${feeling} ${name}.`,
      ),
      card.pick && !isOver
        ? ` Next, the agent ${next} and tells you here when it's ready to check.`
        : "",
    ),
    ...progressRows(card),
  ];
}

function openMenu() {
  $("menu").hidden = false;
  $("shade").hidden = wide;
}
function closeMenu() {
  if (wide) return;
  $("menu").hidden = true;
  $("shade").hidden = true;
}
$("shade").onclick = closeMenu;

/** Parts of the menu that are folded open. It's drawn again with every piece of news. */
const unfolded = new Set();
function fold(key, title, ...children) {
  const node = el(
    "details",
    { open: unfolded.has(key) },
    el("summary", {}, title),
    ...children,
  );
  node.addEventListener("toggle", () =>
    node.open ? unfolded.add(key) : unfolded.delete(key),
  );
  return node;
}

const bigButton = (name, words, onclick, pressed) => {
  const node = button("", onclick, pressed);
  node.className = "big";
  node.append(el("b", {}, name), words ? el("span", {}, words) : "");
  return node;
};

const newsOf = ({ whatsNew, versions: all }) =>
  whatsNew ??
  (all.includes("before")
    ? "A change to this screen"
    : `${all.length - 1} to compare with the app`);

/** The one on screen, marked. It stays after you pick it, until you go to another. */
function openRow() {
  const open = experiment();
  const row = bigButton(open.title, newsOf(open), closeMenu);
  row.setAttribute("aria-current", "true");
  for (const words of ["Open now", open.picked && "Picked"].filter(Boolean))
    row.querySelector("b").append(el("span", { className: "chip" }, words));
  return row;
}

/** What else still needs a pick, in every lab. */
function otherThings() {
  const open = experiment();
  return [
    ...forReview()
      .filter((e) => e !== open)
      .map((e) => bigButton(e.title, newsOf(e), () => review(e.id))),
    ...lab.others.flatMap(({ url, experiments }) =>
      experiments
        .filter((e) => !e.picked)
        .map((e) =>
          bigButton(e.title, newsOf(e), () => {
            window.location.href = `${url}/lab/?exp=${e.id}`;
          }),
        ),
    ),
  ];
}

function switchRow([key, { label, values }]) {
  return [
    el("h3", {}, label),
    el(
      "div",
      { className: "row" },
      ...values.map(([value, words]) =>
        button(
          words,
          () => {
            if (LIKES.includes(key)) like(key, value);
            go({ [key]: value });
          },
          chosen(key, values) === value,
        ),
      ),
    ),
  ];
}

function renderMenu() {
  const { scrollTop } = $("menu");
  const { title, whatsNew, error, picked } = experiment();
  const now = version();
  const current = phones.find((p) => p.v === now) ?? phones[0];
  const things = otherThings();

  const versionRows = versions().flatMap((v) => [
    bigButton(
      nameOf(v, experiment()),
      aboutOf(v),
      () =>
        wide
          ? phones
              .find((p) => p.v === v)
              ?.box.scrollIntoView({ inline: "center", behavior: "smooth" })
          : go({ v }),
      wide ? undefined : v === now,
    ),
    el(
      "div",
      { className: "verdict" },
      !wide && v === now ? verdictButtons(current) : null,
      ...verdictRows(v),
    ),
  ]);

  const order = ["ready", "working", "seen", "sent", "done"];
  const rank = (c) => order.indexOf(c.progress.state);
  const notes = lab.cards.filter(isNote).sort((a, b) => rank(a) - rank(b));
  const here = notes.filter(isHere);
  const done = here.filter(isDone);
  const elsewhere = notes.filter((c) => !isHere(c));

  const all = switches();
  const rare = all.filter(([key]) => LIKES.includes(key) && key !== "scheme");
  const labelOf = ([key, { values }]) =>
    values.find(([value]) => value === chosen(key, values))?.[1] ?? at[key];
  const mine = liked();
  const differs = all.some(
    ([key, { values }]) =>
      LIKES.includes(key) &&
      chosen(key, values) !== (mine[key] ?? values[0][0]),
  );

  $("menu").replaceChildren(
    ...[
      el(
        "div",
        { className: "row top" },
        el("span", { className: "quiet" }, "You're reviewing"),
        wide ? null : button("Close", closeMenu),
      ),
      el("h1", {}, title),
      whatsNew ? el("p", {}, whatsNew) : null,
      error ? el("p", {}, `index.ts doesn't load: ${error}`) : null,
      things.length
        ? fold(
            "things",
            el(
              "span",
              {},
              `Review something else (${things.length})`,
              el(
                "span",
                { className: "quiet" },
                `Open now: ${title}${picked ? ", picked" : ""}`,
              ),
            ),
            openRow(),
            ...things,
          )
        : el(
            "p",
            { className: "quiet" },
            picked ? "Nothing left to review." : "Nothing else to review.",
          ),

      el("h2", {}, isChange() ? "Before and after" : "Versions"),
      ...versionRows,

      el("h2", { id: "notes" }, "Your notes"),
      wide
        ? el(
            "p",
            { className: "quiet" },
            "To add one, press Add note above a phone.",
          )
        : button("Add note", () => startNote(current)),
      ...here.filter((c) => !isDone(c)).map(noteRow),
      done.length
        ? fold("done", `Finished (${done.length})`, ...done.map(noteRow))
        : null,
      elsewhere.length
        ? fold(
            "elsewhere",
            `Notes on other things (${elsewhere.length})`,
            ...elsewhere.map(noteRow),
          )
        : null,

      el("h2", {}, "Try it in other situations"),
      el(
        "p",
        { className: "quiet" },
        "These only change this preview. They don't change the design or your app.",
      ),
      ...all.filter((s) => !rare.includes(s)).flatMap(switchRow),
      fold(
        "rare",
        `Theme, text, bar, width: ${rare.map(labelOf).join(", ")}`,
        ...rare.flatMap(switchRow),
      ),
      differs
        ? el(
            "div",
            { className: "note" },
            el(
              "p",
              { className: "quiet" },
              "This link came with its own mode, theme or size.",
            ),
            button("Use my settings", () => {
              for (const key of LIKES) delete at[key];
              go(liked());
            }),
          )
        : null,

      el(
        "p",
        { className: "quiet last" },
        "Vibration, how a drag feels and 3D speed are different in the app. Judge those on a real build.",
      ),
    ].filter(Boolean),
  );
  $("menu").scrollTop = scrollTop;
}

function renderBars() {
  const all = versions();
  // How far the last thing you sent has come, always in sight.
  const [latest] = lab.cards
    .filter((c) => isHere(c) && c.log && !isDone(c) && (isNote(c) || hasSay(c)))
    // One that was resolved on the review board has no time.
    .sort((a, b) => (b.progress.at ?? "").localeCompare(a.progress.at ?? ""));
  for (const phone of phones) {
    const name = nameOf(phone.v, experiment());
    phone.bar.classList.toggle("dark", stateFor(phone.v).scheme === "dark");
    const title = button(
      el("span", {}, `${experiment().title} `, el("b", {}, name)),
      openMenu,
    );
    title.append(el("i", { className: "caret" }));
    title.className = "title";
    phone.bar.replaceChildren(
      ...(wide
        ? [el("span")]
        : [
            title,
            el(
              "div",
              { className: "dots" },
              ...all.map((v) =>
                el("i", { className: v === phone.v ? "on" : "" }),
              ),
            ),
          ]),
      el(
        "div",
        { className: "right" },
        latest && !wide
          ? button(
              el(
                "b",
                { className: `chip ${latest.progress.state}` },
                STATES[latest.progress.state][1],
              ),
              () => {
                openMenu();
                if (isNote(latest)) $("notes").scrollIntoView();
              },
            )
          : null,
        Object.assign(
          button("Add note", () => startNote(phone)),
          { className: "add" },
        ),
      ),
    );
    if (wide)
      phone.head.replaceChildren(
        el("p", {}, el("b", {}, name), ` ${aboutOf(phone.v)}`),
        verdictButtons(phone),
      );
  }
}

// ---- The first visit

const HINTS = wide
  ? [
      ["#menu .big", "Your versions, your notes and what became of them."],
      [".head .row", "Like a version, or pick the one you want."],
      [".add", "To say more, press this and then the spot you mean."],
    ]
  : [
      [".title", "Tap the name for all versions, and to like or pick one."],
      [".dots", "Or swipe left and right on the screen to compare them."],
      [".add", "To say more, tap this and then the spot you mean."],
    ];
function hint(n = 0) {
  let target = HINTS[n] && document.querySelector(HINTS[n][0]);
  // A narrow phone has no room for the dots.
  if (target && !target.offsetWidth) target = document.querySelector(".bar");
  $("hint").hidden = !target;
  if (!target) return;
  setCookie("labHints", "1");
  $("hint").replaceChildren(
    el("p", {}, HINTS[n][1]),
    button(
      n < HINTS.length - 1 ? `Next (${n + 1} of ${HINTS.length})` : "Got it",
      () => hint(n + 1),
    ),
  );
  const spot = target.getBoundingClientRect();
  const middle = spot.left + Math.min(spot.width, 200) / 2;
  const left = Math.max(
    8,
    Math.min(middle - 40, window.innerWidth - $("hint").offsetWidth - 8),
  );
  $("hint").style.cssText =
    `top:${spot.bottom + 10}px;left:${left}px;--tip:${middle - left}px`;
}

function render() {
  if (!experiment()) {
    phones = [];
    $("menu").hidden = true;
    $("shade").hidden = true;
    const things = otherThings();
    const notes = lab.cards.filter((c) => isNote(c) && !isDone(c));
    $("stage").replaceChildren(
      el(
        "div",
        { className: "empty" },
        el(
          "h1",
          {},
          things.length ? "Pick something to review" : "Nothing left to review",
        ),
        ...things,
        ...(notes.length
          ? [el("h2", {}, "Your notes"), ...notes.map(noteRow)]
          : []),
      ),
    );
    return;
  }
  // So it stays when you pick it, also if it came by itself on an empty page.
  at.exp = experiment().id;
  const shown = wide ? versions() : [version()];
  if (
    phones.length !== shown.length ||
    phones.some((p, i) => wide && p.v !== shown[i])
  ) {
    phones = shown.map(makePhone);
    $("stage").replaceChildren(...phones.map((p) => p.column));
  }
  for (const [i, phone] of phones.entries()) show(phone, shown[i]);
  renderBars();
  renderMenu();
  if (wide) openMenu();
}

/** Changes the link, then what's on screen. */
function go(change) {
  Object.assign(at, change);
  if (!at.page) delete at.page;
  stopWriting();
  window.history.replaceState({ borrowed: borrowed() }, "", linkFor(at));
  render();
}

/** Goes to another experiment. Your settings come along, and what you tried on the last one doesn't. */
function review(exp) {
  closeMenu();
  for (const key of Object.keys(at)) delete at[key];
  go({ ...liked(), exp, v: "current" });
}

if (at.exp && at.exp !== experiment()?.id)
  toast("That one isn't up for review any more");
const { note } = at;
delete at.note;
go(experiment() ? { exp: experiment().id, v: version() } : {});
const opened = note && lab.cards.find((c) => c.id === note);
if (opened) void openNote(opened);
else if (experiment() && !cookie("labHints")) hint();
else if (field.value.trim())
  toast("Your unsent note is still here. Press Add note to go on.");
window.addEventListener("resize", () => {
  for (const phone of phones) place(phone, stateFor(phone.v));
});

// ---- News: new versions, and what agents do with your notes

const NEWS = {
  seen: "The agent has seen what you sent",
  working: "The agent started on it",
  ready: "The agent is done. Have a look",
};
let refreshing = null;
let again = false;
function refresh() {
  again = Boolean(refreshing);
  refreshing ??= (async () => {
    do {
      again = false;
      const next = await load().catch(() => null);
      late = Boolean(next && draft);
      if (!next || late || JSON.stringify(next) === JSON.stringify(lab))
        continue;
      const old = new Map(lab.cards.map((c) => [c.id, c.progress.state]));
      const moved = next.cards.find(
        (c) => old.has(c.id) && old.get(c.id) !== c.progress.state,
      );
      lab = next;
      render();
      if (NEWS[moved?.progress.state]) toast(NEWS[moved.progress.state]);
    } while (again);
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

let line;
let heard;
/** The server says "news" as soon as it answers, so this also catches up. */
function listen() {
  line?.close();
  heard = Date.now();
  line = new EventSource("/lab/api/events");
  line.onmessage = ({ data }) => {
    heard = Date.now();
    if (data === "news") void refresh();
  };
}
listen();
// A phone that slept, or changed networks, can have a dead line that looks open.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) listen();
});
window.addEventListener("online", listen);
setInterval(() => {
  if (!document.hidden && Date.now() - heard > 25_000) listen();
}, 5000);
