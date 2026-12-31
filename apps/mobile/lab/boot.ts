// Makes the browser act like the phone the switches describe.
import { Dimensions, StyleSheet, Text, TextInput } from "react-native";
import { setPreviewSeed } from "@/data/preview-bootstrap.web";
import { changeAppearance } from "@/ui/appearance";
import { parseAppearance } from "@/ui/themes";
import { nearestTo, snapshot } from "./inspect";
import { seedCase } from "./seed";
import { type LabState, labState, setLabState, subscribe } from "./state";

// "Before" is another build of the app, and only a link that says so gets it. After you move around in the app, a
// reload has a link that doesn't.
const isBefore = [...document.scripts].some((s) =>
  s.src.includes("resolver.before="),
);
if (isBefore !== (labState().v === "before"))
  window.location.search = new URLSearchParams(
    labState() as Record<string, string>,
  ).toString();

// The rep slider has a `direction`, which only phones take. Here it's a red message over the bottom of the page.
const { create } = StyleSheet;
Object.assign(StyleSheet, {
  create(styles: Record<string, { direction?: string }>) {
    for (const style of Object.values(styles)) delete style?.direction;
    return create(styles as never);
  },
});

// expo-router asks the browser to say "Leave site?" while a design has unsaved changes. Nothing real is lost here, and
// the design's own question still comes. This runs first, so the router never hears of it.
window.addEventListener(
  "beforeunload",
  (event) => event.stopImmediatePropagation(),
  { capture: true },
);

const textScale = Number(labState().text) || 1;

// react-native-web always says 1 here, and passes this same object to every listener. Ours is the first.
const scaleWindow = () => {
  Dimensions.get("window").fontScale = textScale;
};
Dimensions.addEventListener("change", scaleWindow);
scaleWindow();

interface TextProps {
  style?: unknown;
  allowFontScaling?: boolean;
  maxFontSizeMultiplier?: number | null;
}

/** react-native-web ignores the system text size, so its text components get sizes that are already scaled. */
function scaleText(component: unknown) {
  const target = component as {
    render(props: TextProps, ref: unknown): unknown;
  };
  const { render } = target;
  target.render = (props, ref) => {
    if (props.allowFontScaling === false) return render(props, ref);
    const max = props.maxFontSizeMultiplier;
    const by = max ? Math.min(textScale, max) : textScale;
    const style = StyleSheet.flatten(props.style as never) as
      | Record<string, unknown>
      | undefined;
    const scaled: Record<string, unknown> = { ...style };
    for (const key of ["fontSize", "lineHeight", "letterSpacing"])
      if (typeof scaled[key] === "number") scaled[key] *= by;
    return render({ ...props, style: scaled }, ref);
  };
}
if (textScale !== 1) {
  scaleText(Text);
  scaleText(TextInput);
}

// Without this a note's screenshot has a hole where the 3D is.
const { getContext } = HTMLCanvasElement.prototype;
HTMLCanvasElement.prototype.getContext = function (
  this: HTMLCanvasElement,
  type: string,
  options?: object,
) {
  return getContext.call(this, type, {
    ...options,
    ...(type.startsWith("webgl") && { preserveDrawingBuffer: true }),
  });
} as typeof getContext;

let applied = "";
function applyAppearance() {
  const { scheme, theme, nav } = labState();
  const next = JSON.stringify({ mode: scheme, light: theme, dark: theme, nav });
  if (next === applied) return;
  applied = next;
  changeAppearance(parseAppearance(next));
}
applyAppearance();
subscribe(applyAppearance);

setPreviewSeed((tx, ownerId, nowMs) =>
  seedCase(tx, ownerId, nowMs, labState().data),
);

/** What the lab page around this frame, and Playwright, can call. */
export const lab = {
  /** True once the version shows its data. */
  ready: false,
  state: labState,
  /** Changes what can change in place. A new `data`, `text`, `now` or `exp` needs a new page. */
  set: (change: Partial<LabState>) => setLabState(change),
  nearestTo,
  snapshot,
};
Object.assign(window, { lab });
