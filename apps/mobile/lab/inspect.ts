// Reads the page for a note: what's under a spot, and a copy of what's on screen.

const KIT =
  /^(View|Text|Pressable|ScrollView|Image|TextInput|Animated.*|AnimatedComponent.*|LabScreen|.*(Context|Provider|Boundary|Navigator|Route))$/;

interface Fiber {
  type: unknown;
  return: Fiber | null;
}

function componentName(type: unknown): string | null {
  if (typeof type !== "function") return null;
  const { displayName, name } = type as { displayName?: string; name: string };
  return displayName ?? (name || null);
}

/** The text in an element, with a space between its parts. `textContent` has none. */
function wordsIn(el: Element) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let words = "";
  while (words.length <= 200 && walker.nextNode())
    words += `${walker.currentNode.nodeValue} `;
  return words;
}

/** The label or words at a spot, and the components around it from the inside out. */
export function nearestTo(x: number, y: number) {
  const hit = document.elementFromPoint(x, y);
  let label = "";
  for (let el = hit; el && !label; el = el.parentElement) {
    label = el.getAttribute("aria-label") ?? "";
    // Without the icon font's characters, which mean nothing as text.
    const words = wordsIn(el)
      .replace(/[\uE000-\uF8FF]/g, " ")
      .trim();
    if (!label && words.length <= 80) label = words;
  }
  const components: string[] = [];
  const key =
    hit && Object.keys(hit).find((k) => k.startsWith("__reactFiber$"));
  let fiber = key ? (hit as unknown as Record<string, Fiber>)[key] : null;
  for (; fiber && components.length < 4; fiber = fiber.return) {
    const name = componentName(fiber.type);
    if (name === "LabScreen") break;
    if (name && /^[A-Z]/.test(name) && !KIT.test(name)) components.push(name);
  }
  return { label: label.replace(/\s+/g, " "), components };
}

/** The page as HTML that needs no script: its styles, scroll positions, typed text and 3D as they are now. */
export function snapshot(): string {
  const root = document.documentElement;
  const copy = root.cloneNode(true) as HTMLElement;
  const from = root.querySelectorAll("*");
  const to = copy.querySelectorAll("*");
  from.forEach((el, i) => {
    const twin = to[i];
    if (!twin) return;
    if (el.scrollTop || el.scrollLeft)
      twin.setAttribute("data-scroll", `${el.scrollLeft},${el.scrollTop}`);
    if (el instanceof HTMLInputElement) twin.setAttribute("value", el.value);
    if (el instanceof HTMLTextAreaElement) twin.textContent = el.value;
  });
  // After the walk, since these two change how many elements the copy has.
  from.forEach((el, i) => {
    if (!(el instanceof HTMLCanvasElement)) return;
    const image = document.createElement("img");
    image.setAttribute("style", el.getAttribute("style") ?? "");
    image.className = el.className;
    image.style.width = `${el.clientWidth}px`;
    image.style.height = `${el.clientHeight}px`;
    try {
      image.src = el.toDataURL();
    } catch {
      return;
    }
    to[i]?.replaceWith(image);
  });
  for (const el of copy.querySelectorAll("script, style, noscript, link"))
    el.remove();
  const style = document.createElement("style");
  // The app adds its rules from script, so they aren't in the markup.
  style.textContent = [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText))
    .join("\n");
  copy.querySelector("head")?.append(style);
  return `<!doctype html>${copy.outerHTML}`;
}
