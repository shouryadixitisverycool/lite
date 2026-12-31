import type { ReactionEmoji } from "./reactions.ts";

export type Uuid = string;
export type Timestamp = string;

export type OpenString<T extends string> = T | (string & {});

export type WeightUnit = "kg" | "lb";
export type WorkoutSource = "app" | "hevy";
export type SetType = "normal" | "warmup" | "drop" | "failure";
export type PrKind =
  "weight" | "reps" | "volume" | "oneRm" | "duration" | "distance";
export type ExerciseKind =
  | "weightReps"
  | "repsOnly"
  | "weightedBodyweight"
  | "assistedBodyweight"
  | "duration"
  | "weightDuration"
  | "distanceDuration";
/**
 * How many times a set's weight x reps counts toward volume. 2 means the user
 * logs one side (one dumbbell, one arm) and lifts two.
 */
export type Sides = 1 | 2;
/**
 * Which side a split set's `weightG`, `reps` and `completedAt` belong to. The
 * `other…` fields hold the other side. An "only" set has no other side.
 */
export type SetSide = "left" | "right" | "leftOnly" | "rightOnly";

/**
 * How you do an exercise. `once` and `each` log both sides as one set, and
 * their volume counts once or twice. `leftRight` logs each side on its own.
 * `left` and `right` train only that side.
 */
export type DoneAs = "once" | "each" | "leftRight" | "left" | "right";

export type SyncEntity =
  | "profile"
  | "workout"
  | "exerciseEntry"
  | "set"
  | "routine"
  | "routineFolder"
  | "customExercise"
  | "bodyWeight"
  | "reaction"
  | "comment"
  | "exerciseNote"
  | "exerciseSetting"
  | "inboxMark";

export type DeletableEntity =
  | "workout"
  | "exerciseEntry"
  | "set"
  | "routine"
  | "routineFolder"
  | "bodyWeight"
  | "comment";

export type PullDeletedEntity =
  "workout" | "routine" | "routineFolder" | "bodyWeight";

export type OpKind = "upsert" | "delete";

export type OpRejectionCode =
  "too_large" | "invalid" | "forbidden" | "deleted" | "not_found";

export type ApiErrorCode = OpenString<
  | "unauthorized"
  | "protocol_too_old"
  | "protocol_too_new"
  | "too_large"
  | "bad_request"
  | "invite_not_found"
  | "invite_expired"
  | "already_friends"
  | "self_invite"
  | "not_friends"
  | "rate_limited"
  | "unavailable"
  | "internal"
>;

// ---------------------------------------------------------------------------
// Wire entities returned by pull and push rejection `current` snapshots
// ---------------------------------------------------------------------------

export interface PullProfile {
  id: Uuid;
  ownerId?: Uuid;
  displayName: string;
  weightUnit: OpenString<WeightUnit>;
  /** New workouts start as "Only me". Missing on servers older than PRIVATE_DEFAULT_PROTOCOL_VERSION. */
  privateByDefault?: boolean;
  updatedAt: Timestamp;
}

export interface PullWorkoutSet {
  id: Uuid;
  position: number;
  type: OpenString<SetType>;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  rpe: number | null;
  completedAt: Timestamp | null;
  prKinds: Array<OpenString<PrKind>>;
  /**
   * Null for an even set. This and the `other` fields are missing on servers
   * older than SPLIT_SETS_PROTOCOL_VERSION. A friend's open side has no numbers.
   */
  side?: OpenString<SetSide> | null;
  otherWeightG?: number | null;
  otherReps?: number | null;
  otherCompletedAt?: Timestamp | null;
}

export interface PullExerciseEntry {
  id: Uuid;
  exerciseId: Uuid;
  position: number;
  supersetGroup: number | null;
  restSeconds: number | null;
  notes: string | null;
  /** Overrides the exercise's default. Null or missing means "use the default". */
  sides?: Sides | null;
  sets: PullWorkoutSet[];
}

export interface PullWorkout {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp;
  title: string;
  notes: string | null;
  startedAt: Timestamp;
  finishedAt: Timestamp | null;
  routineId: Uuid | null;
  source: OpenString<WorkoutSource>;
  /** Always false on a friend's workout. */
  private: boolean;
  entries: PullExerciseEntry[];
  /** Active reactions on the workout and its done sets, by everyone who can see it. */
  reactions: PullReaction[];
  /** Oldest first. */
  comments: PullComment[];
}

export interface PullCustomExercise {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp;
  name: string;
  kind: OpenString<ExerciseKind>;
  equipment: string | null;
  primaryMuscles: string[];
  secondaryMuscles: string[];
  archived: boolean;
  /** Missing on servers older than protocol 2, which means 1. */
  sides?: Sides;
}

export interface PullRoutineFolder {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp;
  name: string;
  position: number;
}

export interface RoutineSetTemplate {
  type: OpenString<SetType>;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
}

export interface RoutineExerciseTemplate {
  exerciseId: Uuid;
  supersetGroup: number | null;
  restSeconds: number | null;
  notes: string | null;
  sets: RoutineSetTemplate[];
}

/**
 * The right side of one planned set. The set itself holds the left. It only
 * applies while the set still has this weight and reps, because an app from
 * before split sets can change the set and leave this alone.
 */
export interface RoutineRightSide {
  exerciseId: Uuid;
  /** From 1, across all the routine's sets of this exercise. */
  setNumber: number;
  weightG: number | null;
  reps: number | null;
  rightWeightG: number | null;
  rightReps: number | null;
}

/** An ISO weekday: 1 is Monday, 7 is Sunday. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface PullRoutine {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp;
  name: string;
  folderId: Uuid | null;
  position: number;
  notes: string | null;
  exercises: RoutineExerciseTemplate[];
  /** Missing on servers older than WEEKDAYS_PROTOCOL_VERSION. Empty means unscheduled. */
  weekdays?: Weekday[];
  /** Missing on servers older than SPLIT_SETS_PROTOCOL_VERSION. Empty means every set is even. */
  rightSides?: RoutineRightSide[];
}

export interface PullBodyWeight {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp;
  measuredAt: Timestamp;
  weightG: number;
}

/** Your lasting note on an exercise. Friends never get it. */
export interface PullExerciseNote {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp;
  exerciseId: Uuid;
  /** Null once cleared. */
  text: string | null;
}

/** How you do an exercise. Friends never get it. */
export interface PullExerciseSetting {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp;
  exerciseId: Uuid;
  doneAs: DoneAs;
}

/** How far you've read your notifications. Friends never get it. */
export interface PullInboxMark {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp;
  /** "all", or one notification. */
  key: string;
  seenAt: Timestamp | null;
  clearedAt: Timestamp | null;
}

/** Nested in its workout. */
export interface PullReaction {
  id: Uuid;
  /** Who reacted. May be a friend of the workout's owner you don't know. */
  ownerId: Uuid;
  /** Null for a reaction to the whole workout. */
  setId: Uuid | null;
  emoji: OpenString<ReactionEmoji>;
  updatedAt: Timestamp;
}

/** Nested in its workout. */
export interface PullComment {
  id: Uuid;
  ownerId: Uuid;
  text: string;
  /** Server time. */
  createdAt: Timestamp;
}

/** The name of someone who reacted or commented, and nothing else about them. */
export interface PullPerson {
  userId: Uuid;
  displayName: string;
}

// ---------------------------------------------------------------------------
// Field patches for push upsert operations
// ---------------------------------------------------------------------------

export interface ProfilePatch {
  displayName?: string;
  weightUnit?: WeightUnit;
  privateByDefault?: boolean;
}

export interface WorkoutCreateFields {
  title: string;
  startedAt: Timestamp;
  notes?: string | null;
  finishedAt?: Timestamp | null;
  routineId?: Uuid | null;
  source?: WorkoutSource;
  private?: boolean;
}

export interface WorkoutPatch {
  title?: string;
  notes?: string | null;
  startedAt?: Timestamp;
  finishedAt?: Timestamp | null;
  routineId?: Uuid | null;
  source?: WorkoutSource;
  private?: boolean;
}

export interface ExerciseEntryCreateFields {
  workoutId: Uuid;
  exerciseId: Uuid;
  position: number;
  supersetGroup?: number | null;
  restSeconds?: number | null;
  notes?: string | null;
  sides?: Sides | null;
}

export interface ExerciseEntryPatch {
  workoutId?: Uuid;
  exerciseId?: Uuid;
  position?: number;
  supersetGroup?: number | null;
  restSeconds?: number | null;
  notes?: string | null;
  sides?: Sides | null;
}

export interface SetCreateFields {
  workoutId: Uuid;
  entryId: Uuid;
  position: number;
  type?: SetType;
  weightG?: number | null;
  reps?: number | null;
  durationS?: number | null;
  distanceM?: number | null;
  rpe?: number | null;
  completedAt?: Timestamp | null;
  prKinds?: PrKind[];
  /** Null for an even set. See docs/sync/data-model.md, "Split sets". */
  side?: SetSide | null;
  otherWeightG?: number | null;
  otherReps?: number | null;
  otherCompletedAt?: Timestamp | null;
}

export interface SetPatch {
  workoutId?: Uuid;
  entryId?: Uuid;
  position?: number;
  type?: SetType;
  weightG?: number | null;
  reps?: number | null;
  durationS?: number | null;
  distanceM?: number | null;
  rpe?: number | null;
  completedAt?: Timestamp | null;
  prKinds?: PrKind[];
  /** Null for an even set. See docs/sync/data-model.md, "Split sets". */
  side?: SetSide | null;
  otherWeightG?: number | null;
  otherReps?: number | null;
  otherCompletedAt?: Timestamp | null;
}

export interface CustomExerciseCreateFields {
  name: string;
  kind: ExerciseKind;
  equipment?: string | null;
  primaryMuscles?: string[];
  secondaryMuscles?: string[];
  archived?: boolean;
  sides?: Sides;
}

export interface CustomExercisePatch {
  name?: string;
  kind?: ExerciseKind;
  equipment?: string | null;
  primaryMuscles?: string[];
  secondaryMuscles?: string[];
  archived?: boolean;
  sides?: Sides;
}

export interface RoutineFolderCreateFields {
  name: string;
  position: number;
}

export interface RoutineFolderPatch {
  name?: string;
  position?: number;
}

export interface RoutineCreateFields {
  name: string;
  position: number;
  exercises: RoutineExerciseTemplate[];
  folderId?: Uuid | null;
  notes?: string | null;
  weekdays?: Weekday[];
  rightSides?: RoutineRightSide[];
}

export interface RoutinePatch {
  name?: string;
  folderId?: Uuid | null;
  position?: number;
  notes?: string | null;
  exercises?: RoutineExerciseTemplate[];
  weekdays?: Weekday[];
  rightSides?: RoutineRightSide[];
}

export interface BodyWeightCreateFields {
  measuredAt: Timestamp;
  weightG: number;
}

export interface BodyWeightPatch {
  measuredAt?: Timestamp;
  weightG?: number;
}

export interface ReactionCreateFields {
  workoutId: Uuid;
  /** Leave out for a reaction to the whole workout. */
  setId?: Uuid;
  emoji?: ReactionEmoji;
  removed?: boolean;
}

export interface ReactionPatch {
  workoutId?: Uuid;
  setId?: Uuid;
  emoji?: ReactionEmoji;
  removed?: boolean;
}

export interface CommentCreateFields {
  workoutId: Uuid;
  text: string;
}

export interface CommentPatch {
  workoutId?: Uuid;
  text?: string;
}

/** Always whole, so it creates the row where it's missing. */
export interface ExerciseNoteFields {
  exerciseId: Uuid;
  text: string | null;
}

/** Always whole, like a note. */
export interface ExerciseSettingFields {
  exerciseId: Uuid;
  doneAs: DoneAs;
}

/** Always with its key. The later time wins, field by field. */
export interface InboxMarkFields {
  key: string;
  seenAt?: Timestamp;
  clearedAt?: Timestamp;
}

export interface EntityPatchMap {
  profile: ProfilePatch;
  workout: WorkoutPatch;
  exerciseEntry: ExerciseEntryPatch;
  set: SetPatch;
  customExercise: CustomExercisePatch;
  routineFolder: RoutineFolderPatch;
  routine: RoutinePatch;
  bodyWeight: BodyWeightPatch;
  reaction: ReactionPatch;
  comment: CommentPatch;
  exerciseNote: ExerciseNoteFields;
  exerciseSetting: ExerciseSettingFields;
  inboxMark: InboxMarkFields;
}

// ---------------------------------------------------------------------------
// Push & Pull wire messages
// ---------------------------------------------------------------------------

export interface UpsertOp<E extends SyncEntity = SyncEntity> {
  opId: Uuid;
  entity: E;
  id: Uuid;
  kind: "upsert";
  fields: EntityPatchMap[E];
}

export interface DeleteOp<E extends DeletableEntity = DeletableEntity> {
  opId: Uuid;
  entity: E;
  id: Uuid;
  kind: "delete";
}

export type SyncOp =
  | UpsertOp<"profile">
  | UpsertOp<"workout">
  | UpsertOp<"exerciseEntry">
  | UpsertOp<"set">
  | UpsertOp<"customExercise">
  | UpsertOp<"routineFolder">
  | UpsertOp<"routine">
  | UpsertOp<"bodyWeight">
  | UpsertOp<"reaction">
  | UpsertOp<"comment">
  | UpsertOp<"exerciseNote">
  | UpsertOp<"exerciseSetting">
  | UpsertOp<"inboxMark">
  | DeleteOp;

export interface PushRequest {
  ops: SyncOp[];
}

export type PushCurrentSnapshot =
  | PullProfile
  | PullWorkout
  | PullCustomExercise
  | PullRoutine
  | PullRoutineFolder
  | PullBodyWeight
  | PullExerciseNote
  | PullExerciseSetting
  | PullInboxMark;

export interface PushOpAppliedResult {
  opId: Uuid;
  status: "applied";
}

export interface PushOpDuplicateResult {
  opId: Uuid;
  status: "duplicate";
}

export interface PushOpRejectedResult {
  opId: Uuid;
  status: "rejected";
  code: OpenString<OpRejectionCode>;
  message: string;
  current: PushCurrentSnapshot | null;
  deletedEntity?: OpenString<DeletableEntity>;
  deletedId?: Uuid;
}

export type PushOpResult =
  PushOpAppliedResult | PushOpDuplicateResult | PushOpRejectedResult;

export interface PushResponse {
  rev: number;
  results: PushOpResult[];
}

export interface PullOwner {
  userId: Uuid;
  self: boolean;
  displayName: string;
  friendsSince: Timestamp | null;
  /**
   * They accepted your invite, not you theirs. Missing for yourself and on
   * servers older than INBOX_PROTOCOL_VERSION.
   */
  invited?: boolean;
}

export interface PullDeletedTombstone {
  entity: OpenString<PullDeletedEntity>;
  id: Uuid;
  ownerId: Uuid;
}

export interface PullResponse {
  serverTime: Timestamp;
  owners: PullOwner[];
  profile: PullProfile | null;
  workouts: PullWorkout[];
  customExercises: PullCustomExercise[];
  routines: PullRoutine[];
  routineFolders: PullRoutineFolder[];
  bodyWeights: PullBodyWeight[];
  /** Missing on servers older than EXERCISE_NOTES_PROTOCOL_VERSION. */
  exerciseNotes?: PullExerciseNote[];
  /** Missing on servers older than EXERCISE_SETTINGS_PROTOCOL_VERSION. */
  exerciseSettings?: PullExerciseSetting[];
  /** Missing on servers older than INBOX_PROTOCOL_VERSION. */
  inboxMarks?: PullInboxMark[];
  /** Names for the authors of reactions and comments on this page. */
  people: PullPerson[];
  deleted: PullDeletedTombstone[];
  cursor: string;
  hasMore: boolean;
  reset: boolean;
}

export interface MetaResponse {
  version: string;
  commit: string;
  protocolVersion: number;
  minProtocolVersion: number;
}

export interface ApiErrorBody {
  error: ApiErrorCode;
  message?: string;
  minProtocolVersion?: number;
  protocolVersion?: number;
}

// ---------------------------------------------------------------------------
// Invites & friends REST responses
// ---------------------------------------------------------------------------

export interface CreateInviteResponse {
  token: string;
  url: string;
  expiresAt: Timestamp;
}

export interface AcceptInviteResponse {
  friend: {
    userId: Uuid;
    displayName: string;
  };
}

/** `GET /v1/invites/{token}`: who made the invite, shown before accepting. */
export interface InvitePreviewResponse {
  inviter: AcceptInviteResponse["friend"];
}

// ---------------------------------------------------------------------------
// Live WebSocket messages (GET /v1/live)
// ---------------------------------------------------------------------------

export interface LiveHelloMessage {
  t: "hello";
  v: number;
}

export interface LiveChangedMessage {
  t: "changed";
  owner: Uuid;
}

/**
 * Keepalive sent with every WebSocket ping, because JS WebSockets never
 * expose ping frames. Its only job is to reset the client's silence timer.
 */
export interface LivePingMessage {
  t: "ping";
}

export interface LiveUnknownMessage {
  t: string;
  [key: string]: unknown;
}

export type LiveMessage =
  LiveHelloMessage | LiveChangedMessage | LivePingMessage | LiveUnknownMessage;

// ---------------------------------------------------------------------------
// Watch Data Layer v1 payloads (/lite/v1/state, /lite/v1/cmd/<msgId>)
// ---------------------------------------------------------------------------

export interface WatchUpcomingSet {
  setId: Uuid;
  entryId: Uuid;
  exerciseName: string;
  setNumber: number;
  setCount: number;
  type: OpenString<SetType>;
  /** What a tap logs: the set's own value, or the previous performance when it is empty. */
  weightG: number | null;
  /** Same rule as `weightG`. */
  reps: number | null;
  /**
   * True when `weightG` comes from the previous performance, not the user. The watch can show it
   * greyed like the phone's hint. A tap logs it either way. Older phones don't send it: treat a
   * missing key as false.
   */
  weightFromPrevious: boolean;
  /** Same as `weightFromPrevious`, for `reps`. */
  repsFromPrevious: boolean;
  /**
   * Same rule as `weightG`, for a set of a timed exercise (kind `duration`). Null or 0 there means
   * no time, and a tap gets `time_missing`. For other exercises it is the set's own value.
   */
  durationS: number | null;
  /** Same as `weightFromPrevious`, for `durationS`. */
  durationFromPrevious: boolean;
  distanceM: number | null;
  restSeconds: number | null;
  /**
   * Set when the set has sides: the one that's up next, which `weightG` and `reps` belong to. A
   * command for the set must name its side.
   */
  side?: "left" | "right";
}

export interface WatchLastPr {
  setId: Uuid;
  kinds: Array<OpenString<PrKind>>;
}

export type WatchHandledFailureReason = OpenString<
  | "set_removed"
  | "workout_finished"
  | "reps_missing"
  | "time_missing"
  | "side_missing"
  | "side_removed"
  | "invalid"
>;

export interface WatchHandledOk {
  msgId: Uuid;
  ok: true;
}

export interface WatchHandledError {
  msgId: Uuid;
  ok: false;
  reason: WatchHandledFailureReason;
}

export type WatchHandledCommand = WatchHandledOk | WatchHandledError;

export interface WatchStatePayload {
  v: 1;
  phoneMaxV: number;
  workoutId: Uuid | null;
  title: string | null;
  startedAt: Timestamp | null;
  weightUnit: WeightUnit;
  upcoming: WatchUpcomingSet[];
  restEndsAt: Timestamp | null;
  /** The other side's rest, while the set up next has sides and that side is resting too. */
  otherRestEndsAt?: Timestamp;
  lastPr: WatchLastPr | null;
  handled: WatchHandledCommand[];
}

export interface WatchSetDoneCommand {
  v: 1;
  msgId: Uuid;
  t: "setDone";
  workoutId: Uuid;
  setId: Uuid;
  /** Which side was done. Needed when the set has sides. */
  side?: "left" | "right";
  completedAt: Timestamp;
}

export interface WatchSetUndoneCommand {
  v: 1;
  msgId: Uuid;
  t: "setUndone";
  workoutId: Uuid;
  setId: Uuid;
  /** As in `setDone`. */
  side?: "left" | "right";
}

export type WatchCommandPayload = WatchSetDoneCommand | WatchSetUndoneCommand;
