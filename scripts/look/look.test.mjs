// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the cases are source code.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  checkFiles,
  compare,
  countUp,
  growth,
  openParser,
  shrink,
} from "./check.mjs";

const parser = openParser();
after(() => parser.close());

const TYPE = `export const roles = {
  body: { fontSize: 16 },
  small: { fontSize: 14 },
} satisfies Record<string, TextStyle>;`;

/** "rule value" for each fault in one file, and what's wrong with its look-oks. */
function look(source, path = "home/a.tsx") {
  const { faults, problems } = checkFiles(
    { "ui/type.ts": TYPE, [path]: source },
    parser,
  );
  return [
    ...faults.map((f) => `${f.rule} ${f.value}`),
    ...problems.map((p) => p.problem),
  ];
}
const clean = (source, path) => assert.deepEqual(look(source, path), []);
const fails = (source, expected, path) =>
  assert.deepEqual(look(source, path), [].concat(expected));

test("a text size has to be a role's", () => {
  clean(
    "const size = 15; const F = ({ size }: P) => <Text style={{ fontSize: size }} />;",
  );
  fails("const s = { a: { fontSize: 15 } };", "text-size 15");
  fails("<Text style={{ fontSize: big ? 16 : 17 }} />", "text-size 17");
  fails("const NAME = 22; const s = { fontSize: NAME };", "text-size 22");
  clean("const s = { a: { fontSize: 16 }, b: { fontSize: big ? 14 : 16 } };");
  // Text in a picture grows with the picture.
  clean("const s = { fontSize: 5.4 * u, lineHeight: 15 };");
  clean("// fontSize: 15\nconst s = 'fontSize: 15';");
});

test("a corner has to be one of the kit's, or round", () => {
  clean(
    "const s = { height: small ? 36 : 44, borderRadius: small ? 18 : 22 };",
  );
  fails("const s = { borderRadius: 12 };", "corner-radius 12");
  fails("const s = { borderTopLeftRadius: 28 };", "corner-radius 28");
  fails("const s = { height: 60, borderRadius: 28 };", "corner-radius 28");
  clean("const s = { borderRadius: 8, borderTopLeftRadius: 0 };");
  clean("const s = { width: 52, height: 52, borderRadius: 26 };");
  clean("const s = { minHeight: 56, borderRadius: 28 };");
  clean(
    "const s = { borderRadius: size / 2, borderBottomLeftRadius: OUTER - 1 };",
  );
});

test("a colour has to come from the theme", () => {
  fails('const s = { color: "#FF6B1A" };', "raw-colour #FF6B1A");
  fails('<Icon color="white" />', "raw-colour white");
  fails('const s = { borderColor: on ? c.text : "#abc" };', "raw-colour #abc");
  fails(
    'const s = { backgroundColor: "rgba(255, 107, 26, 0.2)" };',
    "raw-colour rgba(255, 107, 26, 0.2)",
  );
  fails(
    'const s = { color: "rgba(0,0,0,0.5)" };',
    "raw-colour rgba(0,0,0,0.5)",
  );
  fails(
    'const s = { backgroundColor: "rgba(0,0,0,1)" };',
    "raw-colour rgba(0,0,0,1)",
  );
  clean('const s = { color: c.text, backgroundColor: "transparent" };');
  clean('<Icon color="muted" />; const theme = { name: "red" };');
  // Shadows and dims are the same in every theme.
  clean('const s = { backgroundColor: "rgba(0,0,0,0.45)" };');
  clean(
    "const s = { boxShadow: `0 4px 16px rgba(0,0,0,${dark ? 0.5 : 0.16})` };",
  );
  clean('const s = { shadowColor: "#000", shadowOpacity: 0.2 };');
  clean('const url = "https://example.com/page#abcdef";');
  clean('const dark = inkOn(c.accent) === "#000000";');
  clean('const accent = "#FF6B1A";', "ui/palettes.ts");
  clean('const steel = "#B6BDC7";', "iron/models.ts");
  // The controls on top of the 3D follow the theme.
  fails('const steel = "#B6BDC7";', "raw-colour #B6BDC7", "iron/loader.tsx");
});

test("dots, bullets and dashes don't join text", () => {
  fails('[a, b].join(" · ")', "separator ·");
  fails("const t = `${sets} sets \\u2022 ${time}`;", "separator •");
  fails("<Text>{sets} sets &middot; {time}</Text>", "separator ·");
  fails("<Text>Rest — then go</Text>", "separator —");
  fails('const t = "Monday – Friday";', "separator –");
  clean('const t = [a, b].join(", ");');
  clean('const t = reps ?? "–"; const range = "5–8";');
  clean('// a · b\nconst parts = line.split(" · ");');
  clean('console.warn("a — b"); throw new Error("a — b");');
  clean(
    'const shown = text === "·"; new RegExp("[·•]"); map.get("a·b"); map.set("a·b", 1); map.get(`${a}·${b}`);',
  );
  fails('const t = notes.replaceAll("\\n", " · ");', "separator ·");
});

test("no gradients", () => {
  fails("<LinearGradient colors={[c.accent, c.glow]} />", "gradient gradient");
  fails(
    "const s = { backgroundImage: `linear-gradient(${c.accent}, ${c.glow})` };",
    "gradient gradient",
  );
  clean("const s = { backgroundColor: c.accent };");
});

test("no stripe down one side", () => {
  fails(
    "const s = { borderLeftWidth: 2, borderLeftColor: c.accent };",
    "side-stripe borderLeftWidth 2",
  );
  fails(
    'const s = { width: 4, alignSelf: "stretch", backgroundColor: c.accent };',
    "side-stripe width 4",
  );
  fails(
    "const s = { left: 0, top: 0, bottom: 0, width: 3, backgroundColor: c.accent };",
    "side-stripe width 3",
  );
  fails(
    "const s = { borderLeftWidth: on ? 0 : 4 };",
    "side-stripe borderLeftWidth 4",
  );
  fails(
    'const s = { width: 4, height: "100%", backgroundColor: c.accent };',
    "side-stripe width 4",
  );
  fails(
    'const s = { width: on ? 0 : 4, height: "100%", backgroundColor: c.accent };',
    "side-stripe width 4",
  );
  // A drawn arrow.
  clean("const s = { borderTopWidth: 2, borderRightWidth: 2 };");
  // The reason goes above the line at fault, not above the style.
  clean(
    "const s = {\n  color: c.text,\n  // look-ok side-stripe: a drawn bracket\n  borderLeftWidth: 4,\n};",
  );
  // A track, and a scrollbar.
  clean(
    'const s = { width: 8, alignSelf: "stretch", backgroundColor: c.secondary };',
  );
  clean(
    "const s = { right: 0, top: 0, bottom: 0, width: 4, backgroundColor: c.text };",
  );
  clean("const s = { borderLeftWidth: 1, borderColor: c.line };");
  clean("const s = { borderBottomWidth: 2, borderColor: c.line };");
  clean("const s = { borderLeftWidth: 6, borderRightWidth: 6 };");
  clean("const s = { width: 4, height: 12, backgroundColor: c.accent };");
});

test("a raw error stays off the screen", () => {
  fails("try { f() } catch (e) { setError(e.message) }", "raw-error e.message");
  fails(
    'f().catch((e) => Alert.alert("Couldn\'t save", String(e)));',
    "raw-error String(e)",
  );
  fails(
    'f().then(g, (e: unknown) => notify("Couldn\'t save", `${e}`));',
    "raw-error e",
  );
  fails(
    `try { f() } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      setState({ kind: "error", text });
    }`,
    "raw-error text",
  );
  fails(
    `try { f() } catch (e) {
      let text = "Failed";
      if (e instanceof Error) text = e.message;
      notify(text);
    }`,
    "raw-error text",
  );
  clean("try { f() } catch (e) { console.warn(e.message, String(e)) }");
  clean('try { f() } catch (e) { notifyFailure("Couldn\'t save", e) }');
  clean("try { f() } catch (e) { throw new Error(String(e)) }");
  clean('try { f() } catch (e) { setGone(e.message === "gone") }');
  clean('__DEV__ && f().catch((e) => Alert.alert("Seed", String(e)));');
  clean('try { f() } catch (e) { Storage.setItem("last", String(e)) }');
  clean('try { f() } catch (e) { setGone(e.message.includes("gone")) }');
  clean("try { f() } catch (e) { setGone(/gone/.test(String(e))) }");
  clean(
    'try { f() } catch (e) { const gone = e.message.includes("gone"); setGone(gone); setFailed(!!e.message) }',
  );
  fails('try { f() } catch (e) { setError("Failed: " + e) }', "raw-error e");
  clean("try { f() } catch (e) { setTimeout(() => log(e.message), 500) }");
  clean('try { f() } catch (e) { SecureStore.setItemAsync("x", e.message) }');
  fails(
    "try { f() } catch (e) { setState((old) => ({ ...old, error: e.message })) }",
    "raw-error e.message",
  );
  fails(
    "function failed(error: unknown) { setError(String(error)) }",
    "raw-error String(error)",
  );
  // The server's own words.
  clean("if (!r.ok) setError(r.message);");
});

test("an error lite made itself may show its reason", () => {
  clean(
    "try { f() } catch (e) { if (e instanceof Gone || e instanceof Refused) setError(e.message) }",
  );
  clean(
    'try { f() } catch (e) { if (!(e instanceof Refused)) notifyFailure("x", e); else setError(e.message) }',
  );
  clean(
    "try { f() } catch (e) { if (!(e instanceof Refused) && !(e instanceof Gone)) return; setError(e.message) }",
  );
  fails(
    "try { f() } catch (e) { if (!(e instanceof Refused) && x) return; setError(e.message) }",
    "raw-error e.message",
  );
  fails(
    "try { f() } catch (e) { if (e instanceof Refused || e instanceof Error) setError(e.message) }",
    "raw-error e.message",
  );
  clean(
    "try { f() } catch (e) { if (e instanceof Refused) setError(e.message) }",
  );
  clean(
    `try { f() } catch (e) {
      if (!(e instanceof Refused)) throw e;
      setError(e.message);
    }`,
  );
  fails(
    `try { f() } catch (e) {
      if (e instanceof Refused) setError(e.message);
      else setError(String(e));
    }`,
    "raw-error String(e)",
  );
});

test("look-ok allows one case and has to say why", () => {
  clean(
    "// look-ok text-size: fitted to its 48 button\nconst s = { fontSize: 26 };",
  );
  clean(
    "const s = { fontSize: 26 }; // look-ok text-size: fitted to its button",
  );
  clean(
    "<Text>\n  {/* look-ok separator: the name of a real product */}\n  Lite · Go\n</Text>",
  );
  fails("// look-ok text-size\nconst s = { fontSize: 26 };", [
    "text-size 26",
    'look-ok needs a reason, like "// look-ok text-size: why it\'s right here"',
  ]);
  assert.match(look("// look-ok size: fitted to it\nf();")[0], /needs a rule/);
  // For another rule, or another line.
  fails(
    "// look-ok text-size: fitted to its button\nf();\nconst s = { fontSize: 26 };",
    ["text-size 26", "Nothing here needs look-ok text-size. Remove it."],
  );
});

test("a fault has its own line", () => {
  const { faults } = checkFiles(
    {
      "ui/type.ts": TYPE,
      "a.tsx":
        "// 😀\n<Text>\n  Sets · reps\n</Text>;\nconst s = {\n  fontSize: 15,\n};",
    },
    parser,
  );
  assert.deepEqual(
    faults.map((f) => f.line),
    [3, 6],
  );
});

test("the list fails on a new one and on one that's gone", () => {
  const fault = (value, path = "a.tsx") => ({
    path,
    line: 1,
    rule: "text-size",
    value,
  });
  const listed = countUp([fault("15"), fault("15"), fault("22")]);
  assert.deepEqual(listed, { "a.tsx": { "text-size": { 15: 2, 22: 1 } } });

  const same = [fault("15"), fault("15"), fault("22")];
  assert.deepEqual(compare(same, listed), { fresh: [], stale: [] });
  assert.equal(compare([...same, fault("17")], listed).fresh.length, 1);
  assert.equal(compare([...same, fault("15")], listed).fresh.length, 3);
  assert.equal(
    compare([...same, fault("15", "b.tsx")], listed).fresh.length,
    1,
  );

  const less = [fault("15"), fault("17")];
  assert.deepEqual(
    compare(less, listed).stale.map((e) => [e.value, e.count, e.left]),
    [
      ["15", 2, 1],
      ["22", 1, 0],
    ],
  );
  // Updating takes out, and never adds the 17.
  assert.deepEqual(shrink(less, listed), {
    "a.tsx": { "text-size": { 15: 1 } },
  });
});

test("the list can't grow, but its code can move", () => {
  const before = { "a.tsx": { "text-size": { 15: 2 } } };
  assert.deepEqual(growth(before, { "b.tsx": { "text-size": { 15: 2 } } }), []);
  assert.deepEqual(growth(before, {}), []);
  assert.deepEqual(growth(before, { "a.tsx": { "text-size": { 15: 3 } } }), [
    "text-size 15: 2 before, 3 now",
  ]);
  assert.deepEqual(
    growth(before, { ...before, "b.tsx": { "corner-radius": { 12: 1 } } }),
    ["corner-radius 12: 0 before, 1 now"],
  );
});
