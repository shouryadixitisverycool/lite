// One person with words beside them: a friend's page and the workout they're in,
// and you on a finished workout and an exercise.
import { type ReactNode, useEffect, useMemo } from "react";
import {
  type StyleProp,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { useLargeText } from "@/ui/large-text";
import { themedStyles } from "@/ui/theme";
import { people, type Scene } from "./engine";
import { isLow, moveOf } from "./moves";
import type { Person } from "./people";
import { figureSpec, type PersonFigure } from "./person-figure";
import { StageBox } from "./stage-box";
import { TurnArea } from "./turn-area";
import { useRoom } from "./use-room";

const HEIGHT = 232;
/** How much of the width the words get. Large type needs more for a word like "Hamstrings". */
const wordsPart = (fontScale: number, large: boolean, width: number) =>
  fontScale > 1.5 || (large && width < 350) ? 0.6 : 0.46;

/** As wide as the screen. Only for a phone that draws 3D (`useGlWorks`). */
export function PersonPanel({
  person,
  figure,
  training = false,
  label,
  testID,
  style,
  children,
}: {
  person: Person;
  figure: PersonFigure;
  /** Training now, which puts a ring around their feet. */
  training?: boolean;
  /** What a tap does, for a screen reader. */
  label: string;
  testID: string;
  style?: StyleProp<ViewStyle>;
  /** The words, on the left. */
  children: ReactNode;
}) {
  const styles = useStyles();
  const room = useRoom();
  const { width, fontScale } = useWindowDimensions();
  const part = wordsPart(fontScale, useLargeText(), width);
  const { id } = person;
  const scene = useMemo((): Scene => {
    const low = isLow(figure.move);
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    return {
      room,
      figures: [{ id, person, at: [0, 0], ...figureSpec(figure, training) }],
      camera: {
        at: [0, tall / 2 - 0.05, 0],
        height: tall + 0.28,
        width: low ? 2 : Math.max(wide, figure.tool === "bar" ? 1.8 : 0),
      },
      inset: { top: 4, bottom: 8, left: width * part, right: 4 },
      floor: { radius: training ? 0 : 0.6 },
    };
  }, [id, person, figure, training, room, width, part]);
  // A turn by hand is for the move you turned.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the move changes
  useEffect(() => people.straighten(), [id, figure.move]);
  // They stop after a while. Their next set gets them going again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the set changes
  useEffect(() => people.wake(), [figure.setId]);
  return (
    <StageBox
      testID={testID}
      nodes={NO_EQUIPMENT}
      scene={scene}
      style={[styles.panel, style]}
    >
      <View style={[styles.words, { width: `${part * 100}%` }]}>
        {children}
      </View>
      <TurnArea
        id={id}
        label={label}
        style={[styles.body, { left: `${part * 100}%` }]}
      />
    </StageBox>
  );
}

const NO_EQUIPMENT: readonly never[] = [];

const useStyles = themedStyles(() => ({
  // Taller when large type needs it.
  panel: { minHeight: HEIGHT },
  words: { paddingLeft: 16, paddingVertical: 16, gap: 4 },
  body: { position: "absolute", top: 0, bottom: 0, right: 0 },
}));
