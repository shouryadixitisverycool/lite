import {
  type FriendsOverview,
  type IncomingReaction,
  readFriendsOverview,
  readIncomingReactions,
  readSelfHome,
  type SelfHome,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import {
  type Plans,
  readCustomGroups,
  readPlans,
  readTowers,
  type Tower,
} from "./timeline-data";

export interface SpaceData {
  mine: Tower[];
  friends: { overview: FriendsOverview["friends"][number]; towers: Tower[] }[];
  overview: FriendsOverview;
  plans: Plans;
  streak: SelfHome["streak"];
  stats: SelfHome["stats"];
  reactions: IncomingReaction[];
  /** Server time minus phone time. Friends' timestamps are server time. */
  offsetMs: number;
}

/** Friends' lanes go back a bit over a year, as far as the year zoom shows. */
const FRIEND_DAYS = 400;

export async function readSpace(
  db: SqlDatabase,
  ownerId: Uuid,
  nowMs: number,
): Promise<SpaceData> {
  const custom = await readCustomGroups(db);
  const mine = await readTowers(db, ownerId, custom);
  const overview = await readFriendsOverview(db, { nowMs });
  const friends: SpaceData["friends"] = [];
  for (const f of overview.friends)
    friends.push({
      overview: f,
      towers: await readTowers(db, f.owner.userId, custom, {
        sinceMs: nowMs - FRIEND_DAYS * 86_400_000,
      }),
    });
  const home = await readSelfHome(db, {
    ownerId,
    nowMs,
    calendarDays: 7,
    recentWorkoutsLimit: 1,
    incomingReactionsLimit: 1,
  });
  return {
    mine,
    friends,
    overview,
    plans: await readPlans(db, ownerId, custom),
    streak: home.streak,
    stats: home.stats,
    reactions: await readIncomingReactions(db, { ownerId }),
    offsetMs: home.serverClockOffsetMs,
  };
}
