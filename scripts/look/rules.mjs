// What docs/LOOK.md says that a computer can judge. Each rule reads the syntax
// tree, so comments never count and a style is found however it's laid out.

import * as ts from "typescript/ast";

/**
 * The corners the kit uses. A shape that's round to its full height isn't held
 * to them, since its radius follows from its size.
 */
export const RADII = [4, 8, 16, 24];

/** Where the themes' colours come from, and the maths and the test helper on them. */
const PALETTE_FILES =
  /^ui\/(palettes|wallpaper-colors|color-math|theme-check)\.ts$/;
/** 3D equipment, people and rooms have their real colours. Their `.tsx` files are controls, which don't. */
const DRAWING = /^(stage|iron)\/.*\.ts$/;

export const HINTS = {
  "text-size": (roles) =>
    `Use <Text role="..."> or a size from ui/type.ts: ${roles.join(", ")}.`,
  "corner-radius": () =>
    `Use ${RADII.slice(0, -1).join(", ")} or ${RADII.at(-1)}. For a pill or a circle, write the box's height or minHeight in the same style and half of it as the radius.`,
  "raw-colour": () =>
    "Use a colour from useColors() or themedStyles, like c.text or c.muted. A new colour goes in ui/palettes.ts, for every theme.",
  separator: () =>
    'Join short facts with a comma, "4 exercises, 12 sets", or put them on two lines. Use "then" for a menu path and "–" for an empty value.',
  gradient: () => "Use one flat colour from the theme.",
  "side-stripe": () =>
    "Set the block apart with space, a heading, a line under it or a surface fill.",
  "raw-error": () =>
    "Use notifyFailure from settings/failure.ts. It logs the error and says what's safe or what to do next.",
};

const named = new Set(
  "white black red green blue yellow orange purple pink brown gray grey teal navy cyan magenta indigo violet".split(
    " ",
  ),
);
const BLACK_SHADE =
  /rgba\(\s*0\s*,\s*0\s*,\s*0\s*,(?!\s*1(\.0*)?\s*\))|#000000(?!ff)[0-9a-f]{2}\b/gi;
const COLOUR = /#(?:[0-9a-f]{8}|[0-9a-f]{6})\b|\b(?:rgb|hsl)a?\(\s*[\d.]/i;
const SHORT_HEX = /^#[0-9a-f]{3,4}$/i;
// An en dash only counts between spaces. Alone it's an empty value, and "5–8" is a range.
const SEPARATOR = /[·•∙⋅●・—›»]|\s–\s/;
const ENTITIES = {
  middot: "·",
  centerdot: "·",
  bull: "•",
  mdash: "—",
  ndash: "–",
  rsaquo: "›",
  raquo: "»",
};
/** Calls whose text is read by code or a developer. */
const NOT_SHOWN =
  /^(split|replace|replaceAll|includes|indexOf|lastIndexOf|startsWith|endsWith|test|match|matchAll|search|get|set|has|require)$/;
/** Calls that put their text in front of the user. */
const SHOWS =
  /^(alert|notify|notifyFailure|confirmAction|announce|announceForAccessibility)$/;
const STATE_SETTER = /^set(?!Timeout$|Interval$|Immediate$)[A-Z]/;
const ERROR_NAME = /^(e|err|error|ex|exception|cause|reason)$/;

const decode = (text) =>
  text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
    dec || hex
      ? String.fromCodePoint(dec ? Number(dec) : Number.parseInt(hex, 16))
      : (ENTITIES[name] ?? all),
  );

const nameOf = (node) =>
  node && (ts.isIdentifier(node) || ts.isStringLiteral(node))
    ? node.text
    : undefined;

/** `notify` in `notify()`, `alert` in `Alert.alert()`. */
const calleeOf = (call) =>
  ts.isPropertyAccessExpression(call.expression)
    ? nameOf(call.expression.name)
    : nameOf(call.expression);

/** `setError(...)`, but not `Storage.setItem(...)`: React's setters aren't methods. */
const showsText = (call) =>
  SHOWS.test(calleeOf(call) ?? "") ||
  STATE_SETTER.test(nameOf(call.expression) ?? "");

const isConsole = (call) =>
  ts.isPropertyAccessExpression(call.expression) &&
  nameOf(call.expression.expression) === "console";

const isText = (node) =>
  ts.isStringLiteral(node) ||
  ts.isNoSubstitutionTemplateLiteral(node) ||
  ts.isTemplateHead(node) ||
  ts.isTemplateMiddle(node) ||
  ts.isTemplateTail(node);

const isComparison = (node) =>
  ts.isBinaryExpression(node) &&
  [
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ].includes(node.operatorToken.kind);

/** Unwraps `(x)`, `x as T`, `x!` and `x satisfies T`. */
function bare(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node))
  )
    node = node.expression;
  return node;
}

/**
 * The plain values an expression can be, so both sides of `a ? 15 : 16`. A
 * constant from the same file counts. A sum doesn't: it's fitted to something.
 */
function valuesOf(node, consts, depth = 0) {
  node = bare(node);
  if (!node || depth > 8) return [];
  const go = (n) => valuesOf(n, consts, depth + 1);
  if (ts.isNumericLiteral(node)) return [{ node, value: Number(node.text) }];
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return [{ node, value: node.text }];
  if (ts.isConditionalExpression(node))
    return [...go(node.whenTrue), ...go(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const kind = node.operatorToken.kind;
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return go(node.right);
    if (
      kind === ts.SyntaxKind.BarBarToken ||
      kind === ts.SyntaxKind.QuestionQuestionToken
    )
      return [...go(node.left), ...go(node.right)];
    return [];
  }
  if (ts.isIdentifier(node) && consts.has(node.text) && !isShadowed(node))
    return go(consts.get(node.text)).map(({ value }) => ({ node, value }));
  return [];
}

const bindsName = (binding, name) =>
  ts.isIdentifier(binding)
    ? binding.text === name
    : (binding.elements ?? []).some((e) => e.name && bindsName(e.name, name));

/** Whether a parameter or a local has the same name as the file's constant. */
function isShadowed(node) {
  const declares = (d) => bindsName(d.name, node.text);
  for (let at = node.parent; at && !ts.isSourceFile(at); at = at.parent) {
    if (ts.isFunctionLike(at) && at.parameters.some(declares)) return true;
    if (
      ts.isBlock(at) &&
      at.statements.some(
        (s) =>
          ts.isVariableStatement(s) &&
          s.declarationList.declarations.some(declares),
      )
    )
      return true;
  }
  return false;
}

const topLevelConsts = (file) =>
  new Map(
    file.statements
      .filter(ts.isVariableStatement)
      .filter((s) => /^(export )?const\b/.test(s.getText(file)))
      .flatMap((s) => [...s.declarationList.declarations])
      .filter((d) => ts.isIdentifier(d.name) && d.initializer)
      .map((d) => [d.name.text, d.initializer]),
  );

/** The text sizes in ui/type.ts, smallest first. */
export function roleSizes(file) {
  const sizes = new Set();
  const visit = (node) => {
    if (ts.isPropertyAssignment(node) && nameOf(node.name) === "fontSize")
      for (const { value } of valuesOf(node.initializer, new Map()))
        sizes.add(value);
    node.forEachChild(visit);
  };
  const roles = topLevelConsts(file).get("roles");
  if (roles) visit(roles);
  return [...sizes].sort((a, b) => a - b);
}

const propOf = (style, key) =>
  style.properties.find(
    (p) => ts.isPropertyAssignment(p) && nameOf(p.name) === key,
  );

/** The plain values `key` can have in this style. */
const valuesIn = (style, key, consts) =>
  valuesOf(propOf(style, key)?.initializer, consts).map((v) => v.value);

/** Round to its full height, like a pill, a dot or a bar. */
function isRound(style, radius, consts) {
  const sides = ["width", "height", "minHeight"]
    .map((key) => valuesIn(style, key, consts).filter(Number.isFinite))
    .filter((sizes) => sizes.length > 0);
  return (
    sides.some((sizes) => sizes.includes(radius * 2)) &&
    sides.every((sizes) => Math.max(...sizes) >= radius * 2)
  );
}

/** Text joined by a dot is only a problem where someone can read it. */
function isShown(node) {
  // A part of a template goes where the whole template does.
  const whole = ts.isTemplateHead(node)
    ? node.parent
    : ts.isTemplateSpan(node.parent)
      ? node.parent.parent
      : node;
  for (let at = node; at.parent; at = at.parent) {
    const up = at.parent;
    if (ts.isCallExpression(up)) {
      if (at === up.expression) continue;
      if (isConsole(up)) return false;
      // Only the arguments themselves: a callback given to `replace` can still return text.
      const callee = calleeOf(up) ?? "";
      const isNewText = /^replace/.test(callee) && at === up.arguments[1];
      if (at === whole && NOT_SHOWN.test(callee) && !isNewText) return false;
    }
    if (
      ts.isNewExpression(up) &&
      /(Error|RegExp|^Set|^Map)$/.test(nameOf(up.expression) ?? "")
    )
      return false;
    if (
      isComparison(up) ||
      ts.isCaseClause(up) ||
      ts.isImportDeclaration(up) ||
      ts.isExportDeclaration(up) ||
      ts.isLiteralTypeNode(up) ||
      (ts.isPropertyAssignment(up) && at === up.name) ||
      (ts.isJsxAttribute(up) && /^(testID|key)$/.test(nameOf(up.name) ?? ""))
    )
      return false;
    if (ts.isStatement(up) || ts.isFunctionLike(up)) return true;
  }
  return true;
}

/** The prop or style key a value is for, through `a ? x : y` and the like. */
function keyOf(node) {
  let at = node;
  while (
    at.parent &&
    (ts.isConditionalExpression(at.parent) ||
      ts.isParenthesizedExpression(at.parent) ||
      ts.isAsExpression(at.parent) ||
      ts.isJsxExpression(at.parent) ||
      ts.isTemplateExpression(at.parent) ||
      ts.isTemplateSpan(at.parent) ||
      ts.isBinaryExpression(at.parent))
  ) {
    // The condition isn't the value.
    if (ts.isConditionalExpression(at.parent) && at === at.parent.condition)
      return undefined;
    if (isComparison(at.parent)) return undefined;
    at = at.parent;
  }
  const up = at.parent;
  return up && (ts.isPropertyAssignment(up) || ts.isJsxAttribute(up))
    ? nameOf(up.name)
    : undefined;
}

/** Whether `test` being true means `name` is an error lite made itself, with a message for the user. */
function namesKnownError(test, name) {
  test = bare(test);
  if (!ts.isBinaryExpression(test)) return false;
  if (test.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return (
      namesKnownError(test.left, name) || namesKnownError(test.right, name)
    );
  if (test.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    return (
      namesKnownError(test.left, name) && namesKnownError(test.right, name)
    );
  return (
    test.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
    nameOf(bare(test.left)) === name &&
    !/^(Error|\w*(Type|Range|Syntax|Reference|Eval|URI|Aggregate)Error|DOMException)$/.test(
      nameOf(test.right) ?? "",
    )
  );
}

/** Whether `test` being false means the same, as in `!(e instanceof Refused)`. */
function deniesKnownError(test, name) {
  test = bare(test);
  if (ts.isBinaryExpression(test)) {
    const denies = (side) => deniesKnownError(side, name);
    const kind = test.operatorToken.kind;
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken)
      return denies(test.left) && denies(test.right);
    if (kind === ts.SyntaxKind.BarBarToken)
      return denies(test.left) || denies(test.right);
  }
  return (
    ts.isPrefixUnaryExpression(test) &&
    test.operator === ts.SyntaxKind.ExclamationToken &&
    namesKnownError(test.operand, name)
  );
}

const leaves = (node) => {
  const last = ts.isBlock(node) ? node.statements.at(-1) : node;
  return (
    last !== undefined &&
    (ts.isReturnStatement(last) || ts.isThrowStatement(last))
  );
};

/** The error's own type was checked before it got here. */
function isKnownError(node, name) {
  for (let at = node; at.parent; at = at.parent) {
    const up = at.parent;
    if (ts.isIfStatement(up) && at === up.thenStatement)
      if (namesKnownError(up.expression, name)) return true;
    if (ts.isIfStatement(up) && at === up.elseStatement)
      if (deniesKnownError(up.expression, name)) return true;
    if (ts.isConditionalExpression(up) && at === up.whenTrue)
      if (namesKnownError(up.condition, name)) return true;
    if (ts.isConditionalExpression(up) && at === up.whenFalse)
      if (deniesKnownError(up.condition, name)) return true;
    if (
      ts.isBinaryExpression(up) &&
      at === up.right &&
      up.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      namesKnownError(up.left, name)
    )
      return true;
    // `if (!(e instanceof Refused)) return;` above it.
    if (ts.isBlock(up))
      for (const s of up.statements) {
        if (s === at) break;
        if (
          ts.isIfStatement(s) &&
          leaves(s.thenStatement) &&
          deniesKnownError(s.expression, name)
        )
          return true;
      }
  }
  return false;
}

/** `up` only takes a yes or no from `at`, as in `/gone/.test(at)`, `at.includes("gone")` or `!at`. */
function asksOnly(up, at) {
  if (ts.isCallExpression(up) && up.expression !== at) {
    const callee = calleeOf(up) ?? "";
    return (
      callee === "Boolean" ||
      (NOT_SHOWN.test(callee) && !/^replace/.test(callee))
    );
  }
  if (ts.isPropertyAccessExpression(up) && ts.isCallExpression(up.parent)) {
    const method = nameOf(up.name) ?? "";
    return NOT_SHOWN.test(method) && !/^(replace|split|match)/.test(method);
  }
  return (
    isComparison(up) ||
    (ts.isPrefixUnaryExpression(up) &&
      up.operator === ts.SyntaxKind.ExclamationToken) ||
    (ts.isConditionalExpression(up) && at === up.condition)
  );
}

/** Whether this node ends up on the screen, and not in the log or in another function. */
function reachesUser(node) {
  for (let at = node; at.parent; at = at.parent) {
    const up = at.parent;
    if (asksOnly(up, at)) return false;
    if (ts.isCallExpression(up) && up.expression !== at) {
      if (isConsole(up)) return false;
      const callee = calleeOf(up);
      if (showsText(up))
        // The second argument is the error itself, for the log.
        return !(callee === "notifyFailure" && up.arguments[1] === at);
      // String(e), or a helper that tidies it.
      continue;
    }
    if (ts.isJsxExpression(up))
      return !(
        ts.isJsxAttribute(up.parent) &&
        !/^(text|title|subtitle|label|message|body|error|reason|hint|description|children|accessibility(Label|Hint))$/.test(
          nameOf(up.parent.name) ?? "",
        )
      );
    if (ts.isIfStatement(up)) return false;
    // `setState((old) => ({ ...old, error: e.message }))`
    if (
      ts.isArrowFunction(up) &&
      at === up.body &&
      ts.isCallExpression(up.parent) &&
      STATE_SETTER.test(nameOf(up.parent.expression) ?? "")
    )
      continue;
    if (ts.isStatement(up) || ts.isFunctionLike(up)) return false;
  }
  return false;
}

/** `__DEV__ && ...`: only a developer sees it. */
function isDevOnly(node) {
  for (let at = node; at.parent; at = at.parent) {
    const up = at.parent;
    if (
      ts.isBinaryExpression(up) &&
      at === up.right &&
      nameOf(bare(up.left)) === "__DEV__"
    )
      return true;
    if (
      ts.isIfStatement(up) &&
      at === up.thenStatement &&
      nameOf(bare(up.expression)) === "__DEV__"
    )
      return true;
  }
  return false;
}

/** The name and body for each thrown error this node catches. */
function caughtBy(node) {
  if (ts.isCatchClause(node)) {
    const name = nameOf(node.variableDeclaration?.name);
    return name ? { name, body: node.block } : null;
  }
  if (
    !ts.isArrowFunction(node) &&
    !ts.isFunctionExpression(node) &&
    !(ts.isFunctionDeclaration(node) && node.body)
  )
    return null;
  const [first] = node.parameters;
  const name = nameOf(first?.name);
  if (!name) return null;
  const call = node.parent;
  const callee = ts.isCallExpression(call) && calleeOf(call);
  const isHandler =
    (callee === "catch" && call.arguments[0] === node) ||
    (callee === "then" && call.arguments[1] === node);
  const isUnknown =
    ERROR_NAME.test(name) &&
    first.type !== undefined &&
    (first.type.kind === ts.SyntaxKind.UnknownKeyword ||
      nameOf(first.type.typeName) === "Error");
  return isHandler || isUnknown ? { name, body: node.body } : null;
}

/**
 * Where an error's own text is shown. Follows it through a constant, as in
 * `const message = String(e); notify("...", message)`.
 */
function rawErrors({ name, body }) {
  const found = [];
  const tainted = new Set();
  const isRaw = (node) => {
    if (ts.isIdentifier(node) && tainted.has(node.text)) return isUse(node);
    if (ts.isPropertyAccessExpression(node))
      return (
        nameOf(bare(node.expression)) === name &&
        /^(message|stack|toString)$/.test(nameOf(node.name))
      );
    if (ts.isCallExpression(node))
      return (
        /^(String|stringify)$/.test(calleeOf(node) ?? "") &&
        nameOf(bare(node.arguments[0])) === name
      );
    // `"Failed: " + e`
    if (
      ts.isIdentifier(node) &&
      node.text === name &&
      ts.isBinaryExpression(node.parent) &&
      node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken
    )
      return true;
    return ts.isTemplateSpan(node) && nameOf(bare(node.expression)) === name;
  };
  const visit = (node) => {
    if (isRaw(node) && !isKnownError(node, name)) {
      const holder = holderOf(node);
      if (holder) tainted.add(holder);
      else if (reachesUser(node) && !isDevOnly(node)) {
        found.push(ts.isTemplateSpan(node) ? node.expression : node);
        return;
      }
    }
    node.forEachChild(visit);
  };
  visit(body);
  return found;
}

/** A name being read, not a key or a declaration. */
const isUse = (node) =>
  !(
    (ts.isPropertyAssignment(node.parent) && node.parent.name === node) ||
    (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) ||
    (ts.isVariableDeclaration(node.parent) && node.parent.name === node) ||
    (ts.isBinaryExpression(node.parent) &&
      node.parent.left === node &&
      node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) ||
    ts.isJsxAttribute(node.parent)
  );

/** `text` in `const text = e instanceof Error ? e.message : String(e)`. */
function holderOf(node) {
  for (let at = node; at.parent; at = at.parent) {
    if (ts.isVariableDeclaration(at.parent))
      return at.parent.initializer === at ? nameOf(at.parent.name) : undefined;
    if (
      ts.isBinaryExpression(at.parent) &&
      at.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      return at.parent.right === at ? nameOf(at.parent.left) : undefined;
    if (
      ts.isStatement(at.parent) ||
      ts.isFunctionLike(at.parent) ||
      asksOnly(at.parent, at)
    )
      return undefined;
  }
  return undefined;
}

/**
 * Every place in one file that breaks a rule. `path` is relative to
 * apps/mobile/src and `sizes` is what `roleSizes` gave.
 */
export function findFaults(path, file, sizes) {
  const faults = [];
  const consts = topLevelConsts(file);
  const add = (rule, node, value) =>
    faults.push({
      rule,
      value: String(value),
      // JSX text starts at the end of the line before it.
      pos:
        node.getStart(file) +
        (ts.isJsxText(node) ? node.text.search(/\S|$/) : 0),
    });

  const checkStyle = (key, value, style) => {
    if (key === "fontSize" && path !== "ui/type.ts")
      for (const v of valuesOf(value, consts))
        if (typeof v.value === "number" && !sizes.includes(v.value))
          add("text-size", v.node, v.value);
    if (/^border\w*Radius$/.test(key))
      for (const v of valuesOf(value, consts))
        if (
          typeof v.value === "number" &&
          v.value !== 0 &&
          !RADII.includes(v.value) &&
          !(style && isRound(style, v.value, consts))
        )
          add("corner-radius", v.node, v.value);
  };

  const checkStripe = (style) => {
    const all = (key) => valuesIn(style, key, consts);
    const sides = ["Left", "Right", "Start", "End", "Top", "Bottom"]
      .map((side) => `border${side}Width`)
      // 1 is a line between two columns.
      .map((key) => [key, Math.max(...all(key).filter(Number.isFinite), 0)])
      .filter(([, width]) => width > 1);
    // More than one is an outline, or a drawn arrow. A line above or below is fine.
    if (sides.length === 1 && !/Top|Bottom/.test(sides[0][0]))
      add("side-stripe", propOf(style, sides[0][0]), sides[0].join(" "));
    // The same drawn as a slim box, in the colour of training or of text. A quiet one is a track or a divider.
    const width = Math.max(...all("width").filter(Number.isFinite), 0);
    const isLoud = /\.(accent|primary|text|error)\b/.test(
      propOf(style, "backgroundColor")?.initializer.getText(file) ?? "",
    );
    if (!(width > 1 && width <= 8) || !isLoud) return;
    const isTall =
      all("alignSelf").includes("stretch") ||
      all("height").includes("100%") ||
      (all("top").length > 0 &&
        all("bottom").length > 0 &&
        all("left").concat(all("start")).includes(0));
    if (isTall) add("side-stripe", propOf(style, "width"), `width ${width}`);
  };

  const checkText = (node) => {
    // A link can end in "#abcdef" or hold a dash.
    const text = node.text.replace(/https?:\/\/\S+/g, "");
    // Only JSX has "&middot;" and the like.
    const inJsx = ts.isJsxText(node) || ts.isJsxAttribute(node.parent);
    const dot = SEPARATOR.exec(inJsx ? decode(text) : text);
    if (dot && isShown(node)) add("separator", node, dot[0].trim());
    if (ts.isJsxText(node)) return;
    if (/-gradient\(/.test(text)) add("gradient", node, "gradient");
    if (PALETTE_FILES.test(path) || DRAWING.test(path) || isCompared(node))
      return;
    const key = keyOf(node) ?? "";
    const isColourKey = /colou?r$|^(fill|stroke|tint)$/i.test(key);
    // See-through black is a shadow or a dim, the same in every theme.
    if (key === "shadowColor" && /^(#000(000)?|black)$/i.test(text)) return;
    const rest = key === "color" ? text : text.replace(BLACK_SHADE, "");
    const raw =
      COLOUR.test(rest) ||
      (isColourKey &&
        (SHORT_HEX.test(rest) || named.has(rest.trim().toLowerCase())));
    if (raw) add("raw-colour", node, text.trim());
  };

  const visit = (node) => {
    if (ts.isPropertyAssignment(node)) {
      const key = nameOf(node.name);
      if (key) checkStyle(key, node.initializer, node.parent);
    } else if (ts.isObjectLiteralExpression(node)) checkStripe(node);
    else if (isText(node) || ts.isJsxText(node)) checkText(node);
    else if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      /Gradient$/.test(nameOf(node.tagName) ?? "")
    )
      add("gradient", node, "gradient");
    const caught = caughtBy(node);
    if (caught)
      for (const raw of rawErrors(caught))
        add("raw-error", raw, raw.getText(file));
    node.forEachChild(visit);
  };
  visit(file);
  // A catch inside a catch sees the same error twice.
  const seen = new Set();
  return faults.filter(({ rule, pos }) => {
    const key = `${rule} ${pos}`;
    return !seen.has(key) && seen.add(key);
  });
}

const isCompared = (node) =>
  isComparison(node.parent) || ts.isCaseClause(node.parent);
