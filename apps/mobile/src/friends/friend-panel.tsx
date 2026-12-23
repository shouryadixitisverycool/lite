// One friend with words beside them: their page, and the workout they're in.
import {
  type FriendBodies,
  muscleLabel,
  type PullOwner,
  type Uuid,
} from "@lite/core";
import type { ReactNode } from "react";
import { StyleSheet } from "react-native";
import { castCrew } from "@/stage/people";
import type { PersonFigure } from "@/stage/person-figure";
import { PersonPanel } from "@/stage/person-panel";
import { mostWorked } from "./figure";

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
  figure: PersonFigure;
  /** Training now, which puts a ring around their feet. */
  training: boolean;
  /** The words, on the left. */
  children: ReactNode;
}) {
  const person = castCrew(selfId, bodies.friendIds).get(owner.userId);
  if (!person) return null;
  const worked = mostWorked(figure.heat).map(muscleLabel).join(", ");
  return (
    <PersonPanel
      testID="friend-panel"
      person={person}
      figure={figure}
      training={training}
      label={`Turn ${owner.displayName} around${worked ? `. Lit up: ${worked}` : ""}`}
      style={styles.panel}
    >
      {children}
    </PersonPanel>
  );
}

const styles = StyleSheet.create({
  // Edge to edge, out of the screen's own padding.
  panel: { marginHorizontal: -16, marginTop: -16 },
});
