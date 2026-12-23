// The little pictures in the picker. Eyes, brows and mouths are drawn from the
// same numbers as the 3D face, so a tile always shows what you get.
import { Image, type ImageSourcePropType, View } from "react-native";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  Path,
  Rect,
} from "react-native-svg";
import type { Brow, Eye, Four, Mouth } from "@/stage/face";
import { TILES } from "./tile-images";

const n = (v: number) => v.toFixed(2);
/** Heights at four even steps along x are exactly a cubic Bezier. SVG's y points down. */
const curve = (c: Four, w: number, lift = 0, back = false) => {
  const p = c.map((y, i) => `${n(-w + (w * 2 * i) / 3)} ${n(-y - lift)}`);
  if (back) p.reverse();
  return `${back ? "L" : "M"}${p[0]} C${p[1]} ${p[2]} ${p[3]}`;
};
const band = (up: Four, low: Four, w: number) =>
  `${curve(up, w)} ${curve(low, w, 0, true)} Z`;

export function EyeTile({
  eye,
  iris,
  ink,
}: {
  eye: Eye;
  iris: string;
  ink: string;
}) {
  const { width: w, round, up, low, line } = eye;
  const shape = band(up, low, w);
  const id = `e${up.join("")}${low.join("")}`.replace(/[^a-z0-9]/g, "_");
  return (
    <Svg width={64} height={48} viewBox="-22 -17 44 33">
      <Defs>
        <ClipPath id={id}>
          <Path d={shape} />
        </ClipPath>
      </Defs>
      <Path
        d={shape}
        fill="#fff"
        stroke="#fff"
        strokeWidth={round * 2}
        strokeLinejoin="round"
      />
      <G clipPath={`url(#${id})`}>
        <Circle cx={0} cy={-0.8} r={eye.iris} fill={iris} />
        <Circle cx={0} cy={-0.8} r={eye.iris / 2} fill="#0B090B" />
      </G>
      <Circle cx={-2} cy={-3.2} r={1.5} fill="#fff" />
      <Path
        d={curve(up, w, round)}
        fill="none"
        stroke={ink}
        strokeWidth={line[0] + line[1] + 0.6}
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function BrowTile({ brow, ink }: { brow: Brow; ink: string }) {
  const [a, b, c] = brow.thick;
  const shift = (k: number): Four => [
    brow.curve[0] + a * k,
    brow.curve[1] + b * k,
    brow.curve[2] + b * k,
    brow.curve[3] + c * k,
  ];
  return (
    <Svg width={64} height={40} viewBox="-22 -15 44 27">
      <Path
        d={band(shift(1), shift(-1), brow.width)}
        fill={ink}
        stroke={ink}
        strokeWidth={0.8}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function MouthTile({ mouth }: { mouth: Mouth }) {
  const { width: w, line, lips, open = 0, teeth = 0 } = mouth;
  // Twelve points a side is smooth at this size, and the shader's bow isn't a Bezier.
  const row = (y: (t: number, x: number) => number) =>
    Array.from({ length: 25 }, (_, i) => {
      const x = -w + (w * i) / 12;
      const t = Math.abs(x) / w;
      return [x, -y(t, x)] as const;
    });
  const at = (t: number) => {
    const s = 1 - t;
    return (
      s ** 3 * line[0] +
      3 * s * s * t * line[1] +
      3 * s * t * t * line[2] +
      t ** 3 * line[3]
    );
  };
  const body = (t: number) => Math.max(1 - t * t, 0) ** 0.6;
  const path = (a: ReturnType<typeof row>, b?: ReturnType<typeof row>) =>
    `M${[...a, ...(b ? [...b].reverse() : [])].map((p) => `${n(p[0])} ${n(p[1])}`).join("L")}${b ? "Z" : ""}`;
  const middle = row(at);
  const top = row(
    (t, x) =>
      at(t) +
      (lips[0] - lips[2] * Math.exp(-((x / (w * 0.17)) ** 2))) * body(t),
  );
  const bottom = row((t) => at(t) - (lips[1] + open) * body(t));
  return (
    <Svg width={64} height={44} viewBox="-31 -16 62 43">
      <Path d={path(top, bottom)} fill="#B9736B" />
      {open > 0 && (
        <>
          <Path
            d={path(
              middle,
              row((t) => at(t) - open * body(t)),
            )}
            fill="#3D0E0F"
          />
          <Path
            d={path(
              middle,
              row((t) => at(t) - open * teeth * body(t)),
            )}
            fill="#F2F0E8"
          />
        </>
      )}
      <Path
        d={path(middle)}
        fill="none"
        stroke="#53251F"
        strokeWidth={1.4}
        strokeLinecap="round"
      />
    </Svg>
  );
}

/** Rendered once from the real head by scripts, for parts a flat drawing can't show. */
export function HeadTile({ name, size = 64 }: { name: string; size?: number }) {
  const source = (TILES as Record<string, ImageSourcePropType>)[name];
  if (!source) return <View style={{ width: size, height: size }} />;
  return (
    <Image
      source={source}
      style={{ width: size, height: size }}
      accessibilityIgnoresInvertColors
    />
  );
}

export type Glyph =
  | "faces"
  | "head"
  | "hair"
  | "eyes"
  | "brows"
  | "nose"
  | "mouth"
  | "beard"
  | "extras"
  | "dice"
  | "undo"
  | "height"
  | "size"
  | "apart";

export function GlyphIcon({
  name,
  color,
  size = 26,
}: {
  name: Glyph;
  color: string;
  size?: number;
}) {
  const line = {
    fill: "none",
    stroke: color,
    strokeWidth: 1.9,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  } as const;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === "faces" && (
        <>
          <Circle cx={12} cy={12} r={9} {...line} />
          <Circle cx={8.8} cy={10.5} r={1.2} fill={color} />
          <Circle cx={15.2} cy={10.5} r={1.2} fill={color} />
          <Path d="M8 15c2 2 6 2 8 0" {...line} />
        </>
      )}
      {name === "head" && (
        <Path
          d="M5.5 9.5C5.5 5.5 8 3 12 3s6.5 2.5 6.5 6.500c0 6-3 11.5-6.5 11.500S5.5 15.5 5.5 9.500Z"
          {...line}
        />
      )}
      {name === "hair" && (
        <>
          <Path
            d="M5 13C3 6 7 3 12 3s9 3 7 10c-1-3-3-4.5-5-5-3 1.5-6 1-7 1.5-1 .5-1.5 2-2 3.500Z"
            fill={color}
          />
          <Path d="M6 14c.5 4 3 7 6 7s5.5-3 6-7" {...line} />
        </>
      )}
      {name === "eyes" && (
        <>
          <Path
            d="M2.5 12C5 8 8.5 6 12 6s7 2 9.5 6c-2.5 4-6 6-9.5 6s-7-2-9.5-6Z"
            {...line}
          />
          <Circle cx={12} cy={12} r={3} fill={color} />
        </>
      )}
      {name === "brows" && (
        <Path d="M3 15C7 8 14 6 21 11c-6-2-12 0-16 6Z" fill={color} />
      )}
      {name === "nose" && (
        <Path
          d="M13 3c0 5-1 7-4 11-1.5 2.5 0 4 2 4 1.5 0 1.5 1.5 3 1.5 1 0 2-.7 2.5-1.5"
          {...line}
        />
      )}
      {name === "mouth" && (
        <>
          <Path
            d="M2.5 12c3-3.5 6-5 7.5-5 1 0 1.5.700 2 .700S13 7 14 7c1.5 0 4.5 1.5 7.5 5-3 4-6 5.5-9.5 5.500S5.5 16 2.5 12Z"
            {...line}
          />
          <Path d="M3 12c4 1 14 1 18 0" {...line} />
        </>
      )}
      {name === "beard" && (
        <Path
          d="M4 6c1 4 3 6 5 6 1-1.5 2-2 3-2s2 .5 3 2c2 0 4-2 5-6 1 9-3 15-8 15S3 15 4 6Zm5.5 8.500h5c-1 1.5-4 1.5-5 0Z"
          fill={color}
          fillRule="evenodd"
        />
      )}
      {name === "extras" && (
        <>
          <Circle cx={6.5} cy={13} r={4} {...line} />
          <Circle cx={17.5} cy={13} r={4} {...line} />
          <Path d="M10.5 12.500c1-1 2-1 3 0" {...line} />
        </>
      )}
      {name === "dice" && (
        <>
          <Rect x={3.5} y={3.5} width={17} height={17} rx={4} {...line} />
          {[
            [8.3, 8.3],
            [15.7, 8.3],
            [12, 12],
            [8.3, 15.7],
            [15.7, 15.7],
          ].map(([x, y]) => (
            <Circle key={`${x}${y}`} cx={x} cy={y} r={1.5} fill={color} />
          ))}
        </>
      )}
      {name === "undo" && (
        <Path d="M8 5 4 9l4 4M4.5 9H14a5.5 5.5 0 0 1 0 11h-4" {...line} />
      )}
      {name === "height" && (
        <Path
          d="M12 4v16M8.5 7.5 12 4l3.5 3.500M8.5 16.5 12 20l3.5-3.5"
          {...line}
        />
      )}
      {name === "size" && (
        <>
          <Ellipse cx={6} cy={15} rx={2.5} ry={2.5} fill={color} />
          <Ellipse cx={16} cy={12} rx={5.5} ry={5.5} fill={color} />
        </>
      )}
      {name === "apart" && (
        <Path
          d="M4 12h16M7.5 8.5 4 12l3.5 3.500M16.5 8.5 20 12l-3.5 3.5"
          {...line}
        />
      )}
    </Svg>
  );
}
