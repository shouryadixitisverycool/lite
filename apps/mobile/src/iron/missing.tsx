import { useEffect, useMemo, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { Text, themedStyles } from "@/ui/theme";
import { Pad } from "./kit";
import { BAR_ROT } from "./loader";
import type { V3 } from "./math";
import type { NodeSpec } from "./stage";
import { tagNode } from "./tag-hero";
import { useStagePart } from "./use-stage";

/** What's left when the iron isn't there. */
export type Bare = "rack" | "pegs" | "fallen" | "tag" | "crate" | "bar";

function bareNodes(kind: Bare, width: number, cy: number): NodeSpec[] {
  const x = width / 2;
  const u = Math.min(84, width * 0.21);
  const drop = (pos: V3): Pick<NodeSpec, "from" | "exit"> => ({
    from: { pos: [pos[0], pos[1] - 620, pos[2]] },
    exit: { pos: [pos[0], pos[1] + 600, pos[2]], fade: 0 },
  });
  const peg = (id: string, at: V3, height: number, rot: V3): NodeSpec => ({
    id,
    model: { kind: "peg", height },
    pos: at,
    rot,
    size: u * 0.64,
    heft: 0.5,
    ...drop(at),
    shadow: { y: at[1] + 8, w: u * 0.85 },
  });
  switch (kind) {
    case "rack":
      return [-1, 1].map((side) => {
        const pos: V3 = [x + side * u * 1.05, cy - u * 0.5, 0];
        return {
          id: `bare-hook-${side}`,
          model: { kind: "hook" as const },
          pos,
          rot: [-0.12, -0.5, 0] as V3,
          size: u * 1.05,
          ...drop(pos),
        };
      });
    case "pegs":
      return [-1, 0, 1].map((k) =>
        peg(
          `bare-peg-${k}`,
          [x + k * u * 1.35, cy + u, -Math.abs(k) * 90],
          2,
          [-0.34, 0, 0],
        ),
      );
    case "fallen": {
      const at: V3 = [x - u * 1.1, cy + u * 0.2, 0];
      return [
        {
          ...peg("bare-peg-0", at, 2.8, [-0.35, -0.5, 1.36]),
          size: u,
          shadow: { y: cy + u * 1.25, w: u * 2.2 },
        },
      ];
    }
    case "tag":
      return [
        tagNode({ x, y: cy, width: Math.min(width - 110, 270), turn: 0 }),
      ];
    case "crate": {
      const pos: V3 = [x, cy + u * 0.2, 0];
      return [
        {
          id: "bare-crate",
          model: { kind: "crate" },
          pos,
          rot: [0.42, -0.6, 0],
          size: u * 0.74,
          heft: 0.6,
          ...drop(pos),
          shadow: { y: pos[1] + u * 0.9, w: u * 1.9 },
        },
      ];
    }
    case "bar": {
      const pos: V3 = [x - u * 0.6, cy, 0];
      return [
        {
          id: "bar",
          model: { kind: "bar", label: "20" },
          pos,
          rot: BAR_ROT,
          size: u * 1.2,
          heft: 0.4,
          ...drop(pos),
          shadow: { y: cy + u * 1.5, w: u * 1.9 },
        },
      ];
    }
  }
}

/**
 * Nothing here: the bare equipment, one line and one way on. The screen it
 * sits in may set its own objects first, so this goes on after them.
 */
export function Missing({
  bare,
  title,
  detail,
  action,
  onAction,
}: {
  bare: Bare;
  title: string;
  detail?: string | undefined;
  action?: string;
  onAction?: () => void;
}) {
  const styles = useStyles();
  const { width, height } = useWindowDimensions();
  const nodes = useMemo(
    () => bareNodes(bare, width, height * 0.4),
    [bare, width, height],
  );
  useStagePart(nodes);
  return (
    <View style={[styles.missing, { minHeight: height * 0.72 }]}>
      <Text style={styles.title} accessibilityRole="alert">
        {title}
      </Text>
      {detail ? <Text style={styles.detail}>{detail}</Text> : null}
      {action && onAction && (
        <Pad kind="iron" tall label={action} onPress={onAction} />
      )}
    </View>
  );
}

const NONE: readonly NodeSpec[] = [];
/** Most reads land sooner, and a bar that only flashes by is worse than none. */
const PATIENCE_MS = 250;

/** Waiting: the empty bar turns. */
export function Waiting({ label = "Loading" }: { label?: string }) {
  const styles = useStyles();
  const { width, height } = useWindowDimensions();
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), PATIENCE_MS);
    return () => clearTimeout(t);
  }, []);
  const nodes = useMemo(
    () =>
      late
        ? bareNodes("bar", width, height * 0.4).map((n) => ({
            ...n,
            drive: (t: number) => ({ roll: t * 2.6 }),
          }))
        : NONE,
    [late, width, height],
  );
  useStagePart(nodes);
  return <View style={styles.wait} accessible accessibilityLabel={label} />;
}

/** Before a screen's first read lands. If it fails, it says so and offers another go. */
export function Reading({
  what,
  error,
  onRetry,
}: {
  /** Finishes "Loading" and "Couldn't load". */
  what: string;
  error: string | null;
  onRetry: () => void;
}) {
  if (error === null) return <Waiting label={`Loading ${what}`} />;
  return (
    <Missing
      bare="bar"
      title={`Couldn't load ${what}`}
      detail={error}
      action="Try again"
      onAction={onRetry}
    />
  );
}

const useStyles = themedStyles((c) => ({
  missing: {
    flex: 1,
    justifyContent: "flex-end",
    gap: 14,
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  wait: { flex: 1 },
  title: {
    fontSize: 32,
    lineHeight: 36,
    fontWeight: "800",
    textAlign: "center",
  },
  detail: { fontSize: 18, color: c.muted, textAlign: "center" },
}));
