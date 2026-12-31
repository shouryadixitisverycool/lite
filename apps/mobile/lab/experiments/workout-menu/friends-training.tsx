import { LIBRARY_EXERCISES } from "@lite/core";
import { useMemo } from "react";
import { Image, ScrollView, View } from "react-native";
import { Avatar, LiveDot } from "@/friends/components";
import { FAKE_FRIENDS } from "@/friends/dev-seed";
import { castCrew, ME, type Person } from "@/stage/people";
import { doingSet } from "@/stage/person-figure";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useFriendStill } from "../../menus/friend-still";

/** Made up. The app has the same from the friends page: who trains, their lift and their last set. */
const TRAINING = [
  {
    id: FAKE_FRIENDS.mira,
    name: "Mira",
    lift: "Barbell Squat",
    kg: 90,
    reps: 5,
  },
  { id: FAKE_FRIENDS.jun, name: "Jun", lift: "Barbell Curl", kg: 35, reps: 10 },
];
type Training = (typeof TRAINING)[number];

const exerciseOf = (name: string) => {
  const found = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
};

/** Friends who train now, each doing their lift. The heading opens all friends. */
export function FriendsTraining(props: {
  onAll: () => void;
  onFriend: () => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const cast = useMemo(
    () =>
      castCrew(
        ME,
        TRAINING.map((t) => t.id),
      ),
    [],
  );
  return (
    <View>
      <Pressable
        haptic="tap"
        feedback="dim"
        onPress={props.onAll}
        accessibilityRole="button"
        accessibilityLabel={`Friends, ${TRAINING.length} training now`}
        style={styles.head}
      >
        <Text style={[styles.strong, styles.title]}>Friends</Text>
        {!large && <Text role="small">{TRAINING.length} training</Text>}
        <Icon name="chevron_right" size="small" color="muted" />
      </Pressable>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tiles}
      >
        {TRAINING.map((t) => {
          const person = cast.get(t.id);
          return (
            person && (
              <Tile
                key={t.id}
                friend={t}
                person={person}
                onPress={props.onFriend}
              />
            )
          );
        })}
      </ScrollView>
    </View>
  );
}

function Tile(props: {
  friend: Training;
  person: Person;
  onPress: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const { friend, person } = props;
  const { name, lift, kg, reps } = friend;
  const figure = useMemo(
    () => doingSet(exerciseOf(lift), { id: lift, weightG: kg * 1000 }, "kg"),
    [lift, kg],
  );
  const uri = useFriendStill(person, figure, c.background);
  return (
    <Pressable
      haptic="tap"
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}, training now, ${lift}, ${kg} kilograms, ${reps} reps`}
      style={styles.tile}
    >
      <View style={styles.picture}>
        {uri ? (
          <Image source={{ uri }} style={styles.image} />
        ) : (
          uri === null && <Avatar name={name} size={56} />
        )}
      </View>
      <View style={styles.name}>
        <LiveDot size={8} />
        <Text style={styles.strong} numberOfLines={1}>
          {name}
        </Text>
      </View>
      <Text role="small" style={styles.set}>
        {kg} kg × {reps}
      </Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  head: {
    minHeight: 48,
    paddingLeft: 20,
    paddingRight: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  strong: { fontWeight: "600" },
  title: { flex: 1 },
  tiles: { paddingHorizontal: 12, gap: 8 },
  tile: {
    width: 128,
    borderRadius: 20,
    paddingBottom: 12,
    alignItems: "center",
    overflow: "hidden",
    backgroundColor: c.background,
  },
  picture: {
    width: 128,
    height: 124,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  image: { width: 128, height: 128 },
  set: { paddingHorizontal: 8, textAlign: "center" },
  name: {
    maxWidth: "100%",
    paddingHorizontal: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
}));
