// One friend with words beside them: their page, and the workout they're in.
import {
  type FriendBodies,
  muscleLabel,
  type PullOwner,
  type Uuid,
} from "@lite/core";
import { type ReactNode, useEffect, useMemo } from "react";
import { useWindowDimensions, View } from "react-native";
import { people, type Scene } from "@/stage/engine";
import { isLow, moveOf } from "@/stage/moves";
import { castCrew } from "@/stage/people";
import { StageBox } from "@/stage/stage-box";
import { TurnArea } from "@/stage/turn-area";
import { useRoom } from "@/stage/use-room";
import { themedStyles } from "@/ui/theme";
import { type FriendFigure, friendSpec, mostWorked } from "./figure";

const HEIGHT = 232;
/** How much of the width the words get. Large type needs more for a word like "Hamstrings". */
const wordsPart = (fontScale: number) => (fontScale > 1.5 ? 0.56 : 0.46);

/** Only for a phone that draws 3D (`useGlWorks`). */
export function FriendPanel({
  owner,
  bodies,
  selfId,
  figure,
  training,
  children,
}: {
  owner: PullOwner;
  bodies: FriendBodies;
  selfId: Uuid;
  figure: FriendFigure;
  /** Training now, which puts a ring around their feet. */
  training: boolean;
  /** The words, on the left. */
  children: ReactNode;
}) {
  const styles = useStyles();
  const room = useRoom();
  const { width, fontScale } = useWindowDimensions();
  const part = wordsPart(fontScale);
  const id = owner.userId;
  const { friendIds } = bodies;
  const scene = useMemo((): Scene | null => {
    const person = castCrew(selfId, friendIds).get(id);
    if (!person) return null;
    const low = isLow(figure.move);
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    return {
      room,
      figures: [{ id, person, at: [0, 0], ...friendSpec(figure, training) }],
      camera: {
        at: [0, tall / 2 - 0.05, 0],
        height: tall + 0.28,
        width: low ? 2 : Math.max(wide, figure.tool === "bar" ? 1.8 : 0),
      },
      inset: { top: 4, bottom: 8, left: width * part, right: 4 },
      floor: { radius: training ? 0 : 0.6 },
    };
  }, [selfId, friendIds, id, figure, training, room, width, part]);
  // A turn by hand is for the move you turned.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the move changes
  useEffect(() => people.straighten(), [id, figure.move]);
  // They stop after a while. Their next set gets them going again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the set changes
  useEffect(() => people.wake(), [figure.setId]);
  const worked = mostWorked(figure.heat).map(muscleLabel).join(", ");
  return (
    <StageBox
      testID="friend-panel"
      nodes={NO_EQUIPMENT}
      scene={scene}
      style={styles.panel}
    >
      <View style={[styles.words, { width: `${part * 100}%` }]}>
        {children}
      </View>
      <TurnArea
        id={id}
        label={`Turn ${owner.displayName} around${worked ? `. Lit up: ${worked}` : ""}`}
        style={[styles.body, { left: `${part * 100}%` }]}
      />
    </StageBox>
  );
}

const NO_EQUIPMENT: readonly never[] = [];

const useStyles = themedStyles(() => ({
  // Edge to edge, out of the screen's own padding. Taller when large type needs it.
  panel: { marginHorizontal: -16, marginTop: -16, minHeight: HEIGHT },
  words: {
    paddingLeft: 16,
    paddingVertical: 16,
    gap: 4,
  },
  body: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
  },
}));
