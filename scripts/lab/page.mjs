// The lab's page. On a phone it shows one version full screen, and its own controls stay in the strip where the
// status bar would be. On a laptop every version stands side by side. Each phone is a frame with the real app in it.
const $ = (id) => document.getElementById(id);
const wide = window.matchMedia("(min-width: 900px)").matches;
document.body.classList.toggle("wide", wide);

const load = async () => (await fetch("/lab/api/state")).json();
let lab = await load();
/** What the link says. Only what differs from the default is in it. */
const at = Object.fromEntries(new URLSearchParams(window.location.search));
const experiment = () =>
  lab.experiments.find((e) => e.id === at.exp) ?? lab.experiments[0];
const versions = () => experiment().versions;
const version = () => (versions().includes(at.v) ? at.v : versions()[0]);
const nameOf = (v) => (v === "current" ? "Current" : v);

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
const pathOf = () => (/^\/(?!\/)/.test(at.page) ? at.page : experiment().path);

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
  }, 2500);
}
async function post(path, body) {
  const res = await fetch(`/lab/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await res.json();
  if (!res.ok) throw new Error(answer.error);
  // It's saved. If this fails, the next look for news shows it.
  lab = await load().catch(() => lab);
  render();
  return answer;
}

// ---- Phones

/** One for each version shown: `{ v, column, box, frame, bar, head }`. */
let phones = [];
const app = (phone) => phone.frame.contentWindow?.lab;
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

function show(phone, v) {
  const state = stateFor(v);
  phone.v = v;
  place(phone, state);
  const sent = sentTo(v);
  if (phone.key === pageKey(state) && app(phone)) app(phone).set(sent);
  else {
    phone.key = pageKey(state);
    const path = pathOf();
    const query = new URLSearchParams({ ...sent, seed: "lab" });
    // The old page still answers until then.
    phone.loaded = new Promise((done) => {
      phone.frame.addEventListener("load", done, { once: true });
    });
    phone.frame.src = `${path}${path.includes("?") ? "&" : "?"}${query}`;
  }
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

const cardsOf = (v) =>
  lab.cards.filter((c) => c.lab.exp === experiment().id && c.lab.v === v);
const isNote = (card) => card.marks.length > 0;
const isWaiting = (card) => isNote(card) && !card.marks[0].checked;
const verdictOf = (v) => cardsOf(v).find((c) => !isNote(c));

/** Everything on the page that can scroll, in the page's order. */
const scrollers = (phone) =>
  [...phone.frame.contentDocument.querySelectorAll("*")].filter(
    (e) => e.scrollHeight > e.clientHeight + 1,
  );

/** What a note or a verdict says about where it was made. Taken before the keyboard opens. */
function capture(phone, x = 0, y = 0) {
  const state = { ...stateFor(phone.v), w: String(phone.frame.clientWidth) };
  const { pathname, search } = phone.frame.contentWindow.location;
  const query = new URLSearchParams(search);
  for (const key of [...Object.keys(state), "seed"]) query.delete(key);
  const path = pathname + (query.size ? `?${query}` : "");
  const elsewhere = pathname !== experiment().path.split("?")[0];
  return {
    exp: state.exp,
    v: phone.v,
    state,
    link: linkFor(elsewhere ? { ...state, page: path } : state),
    path,
    page: elsewhere ? path : "",
    width: phone.frame.clientWidth,
    height: phone.frame.clientHeight,
    scroll: scrollers(phone).map((e) => Math.round(e.scrollTop)),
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

let draft = null;
function stopWriting() {
  draft = null;
  $("writer").hidden = true;
  for (const node of document.querySelectorAll(".pin, .aim")) node.remove();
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
      `${experiment().title} ${nameOf(phone.v)}`,
      draft.near?.label,
    ]
      .filter(Boolean)
      .join(", ");
    $("writer").hidden = false;
    $("writer").querySelector("textarea").focus();
  });
  phone.box.append(aim);
}
$("cancel").onclick = stopWriting;
$("writer").onsubmit = async (e) => {
  e.preventDefault();
  const field = $("writer").querySelector("textarea");
  const save = $("writer").querySelector("[type=submit]");
  if (!draft || !field.value.trim() || save.disabled) return;
  save.disabled = true;
  try {
    await post("notes", { ...draft, text: field.value });
    field.value = "";
    stopWriting();
    toast("Saved");
  } catch (error) {
    toast(`Not saved. ${error.message}`); // What they typed stays.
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

/** Puts every list back where it was. False if one didn't get that far. */
const scrollBack = (phone, tops) => {
  const all = scrollers(phone);
  return tops.every((top, i) => {
    if (!top) return true;
    all[i]?.scrollTo({ top, behavior: "instant" });
    return Math.abs((all[i]?.scrollTop ?? -9) - top) < 2;
  });
};

/** Opens a note as it was made: its version, switches and scroll, with the pin on its spot. */
async function openNote(card) {
  closeMenu();
  for (const key of Object.keys(at)) delete at[key];
  go({ ...card.lab.state, v: card.lab.v, page: card.lab.page });
  const phone = phones.find((p) => p.v === card.lab.v);
  if (!phone) return;
  await phone.loaded;
  for (let i = 0; i < 100 && !app(phone)?.ready; i++)
    await new Promise((r) => setTimeout(r, 100));
  // The list may still be filling, and a short one can't scroll that far yet.
  for (let i = 0; i < 30 && !scrollBack(phone, card.lab.scroll); i++)
    await new Promise((r) => setTimeout(r, 100));
  pinOn(phone, card.marks[0].x, card.marks[0].y);
  phone.box.scrollIntoView({ inline: "center" });
  toast(card.marks[0].reply || card.marks[0].text);
}

function noteRow(card) {
  const mark = card.marks[0];
  const answer = (ok) => async () => {
    const why = ok ? "" : window.prompt("What's still wrong?");
    if (why === null) return;
    await post("answer", { id: card.id, ok, text: why }).catch((e) =>
      toast(e.message),
    );
  };
  return el(
    "div",
    { className: "note" },
    el("p", {}, mark.text),
    mark.reply ? el("p", { className: "reply" }, `Reply: ${mark.reply}`) : null,
    el(
      "div",
      { className: "row" },
      button("Show", () => openNote(card)),
      mark.resolved ? button("Looks good", answer(true)) : null,
      mark.resolved ? button("Not yet", answer(false)) : null,
    ),
  );
}

// ---- Controls

function verdictRow(phone) {
  const card = verdictOf(phone.v);
  const send = (change, words) => async () => {
    try {
      await post("verdict", {
        ...capture(phone),
        x: undefined,
        y: undefined,
        ...change,
      });
      toast(words);
    } catch (e) {
      toast(`Not saved. ${e.message}`);
    }
  };
  const liked = card?.status === "approved";
  const disliked = card?.status === "rejected";
  const name = nameOf(phone.v);
  return el(
    "div",
    { className: "row" },
    button(
      "Like",
      send(
        { status: liked ? "new" : "approved" },
        liked ? "Like removed" : `You like ${name}`,
      ),
      liked,
    ),
    button(
      "Dislike",
      send(
        { status: disliked ? "new" : "rejected" },
        disliked ? "Dislike removed" : `You don't like ${name}`,
      ),
      disliked,
    ),
    button(
      "Pick this one",
      send(
        { pick: !card?.pick },
        card?.pick ? "Pick removed" : `You picked ${name}`,
      ),
      Boolean(card?.pick),
    ),
  );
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

function renderMenu() {
  const { scrollTop } = $("menu");
  const now = version();
  const current = phones.find((p) => p.v === now) ?? phones[0];
  const shown = wide ? versions() : [now];
  const waiting = shown.flatMap(cardsOf).filter(isWaiting);
  const elsewhere = lab.cards.filter(
    (c) =>
      isWaiting(c) && c.lab.exp === experiment().id && !waiting.includes(c),
  );
  const list = (title, cards) =>
    cards.length ? [el("h2", {}, title), ...cards.map(noteRow)] : [];
  $("menu").replaceChildren(
    ...(wide
      ? []
      : [
          el(
            "div",
            { className: "row" },
            ...versions().map((v) =>
              button(nameOf(v), () => go({ v }), v === now),
            ),
          ),
          el("p", { className: "quiet" }, experiment().about[now] ?? ""),
          verdictRow(current),
          el("p", {}),
          button("Leave a note", () => startNote(current)),
        ]),
    ...(experiment().error
      ? [el("p", {}, `index.ts doesn't load: ${experiment().error}`)]
      : []),
    ...list(
      "To check",
      waiting.filter((c) => c.marks[0].resolved),
    ),
    ...list(
      "Open notes",
      waiting.filter((c) => !c.marks[0].resolved),
    ),
    ...list("On other versions", elsewhere),
    ...switches().flatMap(([key, { label, values }]) => [
      el("h2", {}, label),
      el(
        "div",
        { className: "row" },
        ...values.map(([value, words]) =>
          button(
            words,
            () => go({ [key]: value }),
            chosen(key, values) === value,
          ),
        ),
      ),
    ]),
    el("h2", {}, "Experiments"),
    el(
      "div",
      { className: "row" },
      ...lab.experiments.map((e) =>
        button(
          e.title,
          () => go({ exp: e.id, v: "current" }),
          e === experiment(),
        ),
      ),
      ...lab.others.flatMap((other) =>
        other.experiments.map((e) =>
          button(`${e.title} (${other.name})`, () => {
            window.location.href = `${other.url}/lab/?exp=${e.id}`;
          }),
        ),
      ),
    ),
    el(
      "p",
      { className: "quiet" },
      "Vibration, how a drag feels and 3D speed are different in the app. Judge those on a real build.",
    ),
    ...(wide ? [] : [button("Close", closeMenu)]),
  );
  $("menu").scrollTop = scrollTop;
}

function renderBars() {
  const all = versions();
  for (const phone of phones) {
    const waiting = cardsOf(phone.v).filter(isWaiting).length;
    phone.bar.classList.toggle("dark", stateFor(phone.v).scheme === "dark");
    phone.bar.replaceChildren(
      wide
        ? el("span")
        : button(`${experiment().title} ${nameOf(phone.v)}`, openMenu),
      ...(wide
        ? []
        : [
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
        waiting
          ? button(
              el("b", { className: "count", title: "Notes" }, String(waiting)),
              openMenu,
            )
          : null,
        button("Note", () => startNote(phone)),
      ),
    );
    if (wide)
      phone.head.replaceChildren(
        el(
          "p",
          {},
          el("b", {}, nameOf(phone.v)),
          ` ${experiment().about[phone.v] ?? ""}`,
        ),
        verdictRow(phone),
      );
  }
}

function render() {
  if (!experiment()) {
    $("stage").textContent = "No experiments yet. See scripts/lab/README.md.";
    return;
  }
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
}

/** Changes the link, then what's on screen. */
function go(change) {
  if (change.exp && change.exp !== at.exp) delete at.page;
  Object.assign(at, change);
  if (!at.page) delete at.page;
  stopWriting();
  window.history.replaceState(null, "", linkFor(at));
  render();
}

if (at.exp && at.exp !== experiment()?.id)
  toast(`This lab has no experiment called ${at.exp}`);
go({ exp: experiment()?.id ?? "", v: experiment() ? version() : "" });
if (wide) openMenu();
window.addEventListener("resize", () => {
  for (const phone of phones) place(phone, stateFor(phone.v));
});

// New versions, and replies from agents.
let seen = JSON.stringify(lab);
setInterval(async () => {
  if (document.hidden || draft) return;
  const next = await load().catch(() => null);
  if (!next || JSON.stringify(next) === seen) return;
  seen = JSON.stringify(next);
  lab = next;
  render();
}, 5000);
