import type { ReactNode } from "react";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";

/** Three faces: toward you, lit from above, in shade. */
export interface Faces {
  front: string;
  top: string;
  side: string;
}

/**
 * One block, solid or hollow, `w + deep` by `h + deep`. Hollow means it isn't
 * there yet, the same as a planned set. Whatever is inside sits on its face.
 */
export function Box({
  w,
  h,
  deep,
  faces,
  hollow,
  children,
}: {
  w: number;
  h: number;
  deep: number;
  faces?: Faces;
  /** The line colour of a hollow one. */
  hollow?: string;
  children?: ReactNode;
}) {
  const top = `M0 ${deep}L${deep} 0H${w + deep}L${w} ${deep}Z`;
  const side = `M${w} ${deep}L${w + deep} 0V${h}L${w} ${h + deep}Z`;
  const front = `M0 ${deep}H${w}V${h + deep}H0Z`;
  const line = {
    strokeWidth: hollow ? 3 : 0,
    stroke: hollow ?? "none",
    strokeLinejoin: "round" as const,
  };
  const edge = hollow ? 2 : 0;
  return (
    <View style={{ width: w + deep, height: h + deep }}>
      <Svg
        width={w + deep}
        height={h + deep}
        // Half a line's width of room, so a hollow one isn't cut at the edge.
        viewBox={`${-edge} ${-edge} ${w + deep + edge * 2} ${h + deep + edge * 2}`}
      >
        <Path d={top} fill={faces?.top ?? "none"} {...line} />
        <Path d={side} fill={faces?.side ?? "none"} {...line} />
        <Path d={front} fill={faces?.front ?? "none"} {...line} />
      </Svg>
      <View
        style={{
          position: "absolute",
          left: 0,
          top: deep,
          width: w,
          height: h,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {children}
      </View>
    </View>
  );
}
