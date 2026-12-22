import { useRouter } from "expo-router";
import { type ReactNode, useMemo, useRef } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  RefreshControl,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { CameraSpec, FigureSpec, Scene } from "@/stage/engine";
import { type Person, useRoomColors } from "@/stage/people";
import { useScene } from "@/stage/stage";
import { InRoom, Key, useRoom } from "@/ui/kit";
import { useDock } from "./dock";
import { Floor } from "./floor";
import { useWorkout } from "./workout-store";

/** Room the bar at the top takes, under the status bar. */
const TOP = 68;

/**
 * A place someone stands in: their body in the open part, and the floor
 * carrying on down as the panel their numbers are written on. Scrolling slides
 * the floor up over them.
 */
export function Place({
  person,
  figures,
  camera,
  open,
  floor,
  trails,
  touch,
  top,
  title,
  onBack,
  back = true,
  children,
  dock,
  refreshing,
  onRefresh,
  list,
  scrollRef,
  over,
}: {
  /** Whose space this is. Null for nobody's. */
  person: Person | null;
  figures: readonly FigureSpec[];
  camera: CameraSpec;
  /** How much of the screen stays open for the body, 0 to 1. */
  open: number;
  floor?: Scene["floor"] | undefined;
  trails?: Scene["trails"];
  /** The touch layer over the body, usually a BodyTouch. */
  touch?: ReactNode | undefined;
  /** Keys at the top right. */
  top?: ReactNode | undefined;
  title?: ReactNode | undefined;
  onBack?: (() => void) | undefined;
  back?: boolean | undefined;
  children?: ReactNode | undefined;
  /** Pinned at the thumb, over the floor. */
  dock?: ReactNode | undefined;
  refreshing?: boolean | undefined;
  onRefresh?: (() => void) | undefined;
  /** Replaces the scrolling panel, for long lists. */
  list?:
    | ((
        header: ReactNode,
        bottom: number,
        /** Tells the bar at the top how far the list has gone. */
        onScroll: (e: {
          nativeEvent: { contentOffset: { y: number } };
        }) => void,
      ) => ReactNode)
    | undefined;
  scrollRef?: React.Ref<ScrollViewInstance> | undefined;
  /** Labels that float over the stage. */
  over?: ReactNode | undefined;
}) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const room = useRoomColors(person);
  const router = useRouter();
  const window = Math.round(height * open);
  const scene = useMemo<Scene>(
    () => ({
      figures,
      camera,
      room,
      inset: { top: insets.top + 12, bottom: height - window + 2 },
      ...(floor && { floor }),
      trails,
    }),
    [figures, camera, room, insets.top, height, window, floor, trails],
  );
  useScene(scene);
  const { view } = useWorkout();
  useDock(!!dock);
  // Once the floor reaches the keys at the top it gets a solid edge, so nothing slides behind them.
  const y = useRef(new Animated.Value(0)).current;
  const onScroll = useRef(
    (e: { nativeEvent: { contentOffset: { y: number } } }) =>
      y.setValue(e.nativeEvent.contentOffset.y),
  ).current;
  const edge = insets.top + TOP;
  // Clear of the dock, or of the way back to a running workout.
  const bottom =
    insets.bottom + (dock ? 108 : 28) + (view ? (dock ? 84 : 68) : 0);
  const opening = (
    <View style={{ height: window }}>
      <View style={styles.fill}>{touch}</View>
    </View>
  );
  return (
    <InRoom person={person}>
      <KeyboardAvoidingView style={styles.fill} behavior="padding">
        {over}
        {list ? (
          list(opening, bottom, onScroll)
        ) : (
          <ScrollView
            ref={scrollRef}
            onScroll={onScroll}
            scrollEventThrottle={16}
            style={styles.fill}
            contentContainerStyle={{ minHeight: height }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            {...(onRefresh && {
              refreshControl: (
                <RefreshControl
                  refreshing={refreshing === true}
                  onRefresh={onRefresh}
                  tintColor={room.ink}
                  colors={[room.ink]}
                  progressBackgroundColor={room.floor}
                  progressViewOffset={insets.top + 40}
                />
              ),
            })}
          >
            {opening}
            <Floor bottom={bottom}>{children}</Floor>
          </ScrollView>
        )}
        <Animated.View
          style={[
            styles.edge,
            {
              height: edge,
              backgroundColor: room.floor,
              opacity: y.interpolate({
                inputRange: [window - edge - 20, window - edge + 4],
                outputRange: [0, 1],
                extrapolate: "clamp",
              }),
            },
          ]}
        />
        <View style={[styles.top, { top: insets.top + 8, height: TOP - 8 }]}>
          {back ? (
            <Key
              icon="back"
              label="Back"
              onPress={
                onBack ??
                (() =>
                  router.canGoBack() ? router.back() : router.replace("/"))
              }
            />
          ) : null}
          <View style={styles.title}>{title}</View>
          {top}
        </View>
        {dock ? <Dock>{dock}</Dock> : null}
      </KeyboardAvoidingView>
    </InRoom>
  );
}

function Dock({ children }: { children: ReactNode }) {
  const room = useRoom();
  const { bottom } = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.dock,
        { backgroundColor: room.floor, paddingBottom: bottom + 14 },
      ]}
    >
      {children}
    </View>
  );
}

/** A heading for a stretch of the floor. Used only where a list needs a name. */
export function Mark({
  children,
  right,
}: {
  children: ReactNode;
  right?: ReactNode;
}) {
  return (
    <View style={styles.mark}>
      <View style={styles.markText}>{children}</View>
      {right}
    </View>
  );
}

/** Keeps the newest value reachable from callbacks that must not change. */
export function useLatest<V>(value: V) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: {
    position: "absolute",
    left: 14,
    right: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    pointerEvents: "box-none",
  },
  edge: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    pointerEvents: "none",
  },
  title: { flex: 1, pointerEvents: "box-none" },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 18,
    paddingTop: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  mark: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    marginTop: 10,
  },
  markText: { flex: 1 },
});
