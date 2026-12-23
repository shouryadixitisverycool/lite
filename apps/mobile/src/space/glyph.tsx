import Svg, { Path, Rect } from "react-native-svg";
import { useColors } from "@/ui/theme";

// Drawn here on a 24 grid with square ends, to match the blocks. `f` paths
// are filled, `s` paths are stroked.
const PATHS: Record<string, { s?: string; f?: string }> = {
  plus: { s: "M12 4v16M4 12h16" },
  minus: { s: "M4 12h16" },
  close: { s: "M5 5l14 14M19 5L5 19" },
  // Four corners pulling in: this screen shrinks back to where it came from.
  shrink: { s: "M10 3v7H3M14 21v-7h7M10 10L3 3M14 14l7 7" },
  check: { s: "M4 12.5l5.5 5.5L20 6.5" },
  toss: { s: "M5 13l7-7 7 7M5 20l7-7 7 7" },
  drop: { s: "M5 4l7 7 7-7M5 11l7 7 7-7" },
  down: { s: "M5 9l7 7 7-7" },
  up: { s: "M5 15l7-7 7 7" },
  left: { s: "M15 5l-7 7 7 7" },
  right: { s: "M9 5l7 7-7 7" },
  play: { f: "M7 4l13 8-13 8z" },
  search: { s: "M4 10.5a6.5 6.5 0 1013 0a6.5 6.5 0 10-13 0M15.5 15.5L21 21" },
  more: { f: "M4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4z" },
  trash: { s: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" },
  copy: { s: "M8 8h12v12H8zM16 8V4H4v12h4" },
  note: { s: "M4 5h16M4 10h16M4 15h10" },
  edit: { s: "M4 20v-4L16 4l4 4L8 20z" },
  clock: { s: "M4 12a8 8 0 1016 0a8 8 0 10-16 0M12 7v5l4 2" },
  link: {
    s: "M10 14l4-4M8 11l-3 3a3.5 3.5 0 005 5l3-3M16 13l3-3a3.5 3.5 0 00-5-5l-3 3",
  },
  share: { s: "M12 15V3M7 8l5-5 5 5M4 13v8h16v-8" },
  sync: {
    s: "M20 11a8 8 0 00-14-4L4 9M4 4v5h5M4 13a8 8 0 0014 4l2-2M20 20v-5h-5",
  },
  out: { s: "M14 4H5v16h9M10 12h11M17 8l4 4-4 4" },
  folder: { s: "M3 6h7l2 3h9v10H3z" },
  versus: { f: "M4 4h6v9H4zM14 11h6v9h-6z" },
  rank: { f: "M3 13h5v8H3zM9.500 5h5v16h-5zM16 10h5v11h-5z" },
  phone: { s: "M7 3h10v18H7zM11 18h2" },
  info: { s: "M12 10v8M12 5v2" },
  archive: { s: "M3 5h18v4H3zM5 9v11h14V9M10 13h4" },
  import: { s: "M12 3v12M7 10l5 5 5-5M4 15v6h16v-6" },
  person: { s: "M8 8a4 4 0 108 0a4 4 0 10-8 0M4 21c0-5 3-7 8-7s8 2 8 7" },
  flip: { s: "M4 8h13M13 4l4 4-4 4M20 16H7M11 12l-4 4 4 4" },
  file: { s: "M6 3h8l4 4v14H6zM14 3v4h4" },
};

export type GlyphName = keyof typeof PATHS | "clap";

/** An icon. Decorative: the control around it carries the label. */
export function Glyph({
  name,
  size = 22,
  color,
  weight = 2.4,
}: {
  name: GlyphName;
  size?: number;
  color?: string;
  weight?: number;
}) {
  const c = useColors();
  const ink = color ?? c.text;
  if (name === "clap")
    // Two palms and three sparks.
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Rect
          x={4}
          y={9}
          width={7}
          height={12}
          rx={2}
          fill={ink}
          transform="rotate(-18 7.500 15)"
        />
        <Rect
          x={12}
          y={9}
          width={7}
          height={12}
          rx={2}
          fill={ink}
          transform="rotate(18 15.500 15)"
        />
        <Path
          d="M12 1.500v4M6 3l1.500 3M18 3l-1.500 3"
          stroke={ink}
          strokeWidth={2}
        />
      </Svg>
    );
  const p = PATHS[name];
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {p?.f ? <Path d={p.f} fill={ink} /> : null}
      {p?.s ? (
        <Path d={p.s} stroke={ink} strokeWidth={weight} fill="none" />
      ) : null}
    </Svg>
  );
}
