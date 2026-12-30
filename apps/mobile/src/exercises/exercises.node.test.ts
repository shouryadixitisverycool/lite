import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  type DoneAs,
  type ExerciseKind,
  libraryExerciseId,
  readDoneAs,
  resolveExercise,
  resolveExerciseName,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { writeLocal } from "../data/write";
import { createSetActions } from "../workout/set-actions";
import {
  createCustomExercise,
  readExerciseCatalog,
  setCustomExerciseArchived,
  updateCustomExercise,
} from "./data";
import { draftFrom, emptyDraft, toggleMuscle } from "./logic";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const SQUAT = libraryExerciseId("Barbell_Squat");
const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");

let n = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++n).padStart(12, "0")}`;

async function setup() {
  const db: SqlDatabase = expoSqliteDriver(
    fakeExpoDatabase(new DatabaseSync(":memory:")),
  );
  const store = await SqliteSyncStore.open(db);
  const writer = createLocalWriter({ ownerId: ME, generateId: nextId });
  const actions = createSetActions({ writer, db });
  const triggers: string[] = [];
  const app = { store, sync: { trigger: (r: string) => triggers.push(r) } };
  const write = <T>(fn: Parameters<typeof store.transaction<T>>[0]) =>
    writeLocal(app as never, fn);
  const read = () => store.read((d) => readExerciseCatalog(d, ME));
  const outbox = () => store.transaction((tx) => tx.listOutbox());
  const own = { writer, db, ownerId: ME };
  return { db, store, writer, own, actions, write, read, outbox, triggers };
}

describe("custom exercises", () => {
  it("keeps how you do a new one, once you pick it", async () => {
    const { own, db, write, outbox } = await setup();
    const make = async (
      doneAs: DoneAs | null,
      kind: ExerciseKind = "weightReps",
    ) => {
      const id = nextId();
      const draft = { ...emptyDraft(), kind };
      await write((tx) =>
        createCustomExercise(own, tx, id, draft, `Lift ${id}`, doneAs),
      );
      return readDoneAs(db, { ownerId: ME, exerciseId: id });
    };
    // Nothing picked, so there's no setting to keep.
    expect(await make(null)).toBe("once");
    expect((await outbox()).map((op) => op.entity)).toEqual(["customExercise"]);
    expect(await make("once")).toBe("once");
    expect((await outbox()).at(-1)).toMatchObject({
      entity: "exerciseSetting",
      fields: { doneAs: "once" },
    });
    expect(await make("each")).toBe("each");
    expect(await make("leftRight")).toBe("leftRight");
    expect(await make("right")).toBe("right");
    // Picked before switching to a kind without it.
    expect(await make("leftRight", "duration")).toBe("once");
    expect(await make("each", "repsOnly")).toBe("once");
  });

  it("creates, edits and archives through the writer, queueing a sync op for each", async () => {
    const { own, db, writer, write, read, outbox, triggers } = await setup();
    const id = nextId();
    const draft = toggleMuscle(
      { ...emptyDraft(), equipment: "bands" },
      "glutes",
      "primary",
    );
    await write((tx) =>
      createCustomExercise(own, tx, id, draft, "Banded walk"),
    );
    expect(triggers).toEqual(["local_write"]);

    let { custom } = await read();
    expect(custom).toHaveLength(1);
    expect(custom[0]).toMatchObject({
      id,
      name: "Banded walk",
      kind: "weightReps",
      equipment: "bands",
      primaryMuscles: ["glutes"],
      archived: false,
    });
    const created = (await outbox()).at(-1);
    expect(created).toMatchObject({
      entity: "customExercise",
      rowId: id,
      fields: { name: "Banded walk", kind: "weightReps", equipment: "bands" },
    });

    const existing = custom[0];
    if (!existing) throw new Error("missing");
    // Saving with no changes queues nothing.
    const before = (await outbox()).length;
    await write((tx) =>
      updateCustomExercise(
        { writer, db, ownerId: ME },
        tx,
        id,
        draftFrom(existing),
        draftFrom(existing),
        "Banded walk",
      ),
    );
    expect(await outbox()).toHaveLength(before);

    await write((tx) =>
      updateCustomExercise(
        { writer, db, ownerId: ME },
        tx,
        id,
        draftFrom(existing),
        { ...draftFrom(existing), name: "Monster walk", equipment: null },
        "Monster walk",
      ),
    );
    ({ custom } = await read());
    expect(custom[0]).toMatchObject({ name: "Monster walk", equipment: null });
    expect((await outbox()).at(-1)?.fields).toEqual({
      name: "Monster walk",
      equipment: null,
    });

    await write((tx) => setCustomExerciseArchived(writer, tx, id, true));
    ({ custom } = await read());
    expect(custom[0]?.archived).toBe(true);
    expect((await outbox()).at(-1)?.fields).toEqual({ archived: true });

    await write((tx) => setCustomExerciseArchived(writer, tx, id, false));
    ({ custom } = await read());
    expect(custom[0]?.archived).toBe(false);
  });

  it("never patches kind", async () => {
    const { own, db, writer, write, read } = await setup();
    const id = nextId();
    await write((tx) =>
      createCustomExercise(own, tx, id, emptyDraft(), "Plank"),
    );
    const [existing] = (await read()).custom;
    if (!existing) throw new Error("missing");
    await write((tx) =>
      updateCustomExercise(
        { writer, db, ownerId: ME },
        tx,
        id,
        draftFrom(existing),
        { ...draftFrom(existing), kind: "duration" },
        "Plank",
      ),
    );
    expect((await read()).custom[0]?.kind).toBe("weightReps");
  });

  it("keeps another phone's changes that synced in while the form was open", async () => {
    const { own, db, store, writer, write, read, outbox } = await setup();
    const id = nextId();
    await write((tx) =>
      createCustomExercise(
        own,
        tx,
        id,
        toggleMuscle(
          { ...emptyDraft(), equipment: "barbell" },
          "quadriceps",
          "primary",
        ),
        "Zercher carry",
      ),
    );
    const [opened] = (await read()).custom;
    if (!opened) throw new Error("missing");
    // The form opens and freezes what it started from.
    const baseline = draftFrom(opened);

    // Another phone changes equipment and muscles; a pull writes its row.
    await store.transaction((tx) =>
      tx.upsertCustomExercise({
        ...opened,
        updatedAt: "2026-12-20T12:00:00.000Z",
        equipment: "kettlebell",
        primaryMuscles: ["forearms"],
        secondaryMuscles: ["traps"],
      }),
    );
    const before = (await outbox()).length;

    // The user only renamed it.
    await write((tx) =>
      updateCustomExercise(
        { writer, db, ownerId: ME },
        tx,
        id,
        baseline,
        { ...baseline, name: "Zercher walk" },
        "Zercher walk",
      ),
    );
    expect((await read()).custom[0]).toMatchObject({
      name: "Zercher walk",
      equipment: "kettlebell",
      primaryMuscles: ["forearms"],
      secondaryMuscles: ["traps"],
    });
    const ops = (await outbox()).slice(before);
    expect(ops.map((op) => op.fields)).toEqual([{ name: "Zercher walk" }]);
  });

  it("resolves custom exercises by id next to the library", async () => {
    const { own, write, read } = await setup();
    const id = nextId();
    await write((tx) =>
      createCustomExercise(
        own,
        tx,
        id,
        { ...emptyDraft(), equipment: "barbell" },
        "Zercher carry",
      ),
    );
    const { custom } = await read();
    const byId = new Map(custom.map((e) => [e.id, e]));
    expect(resolveExercise(id, byId)?.equipment).toBe("barbell");
    expect(resolveExercise(SQUAT, byId)?.equipment).toBe("barbell");
    expect(resolveExerciseName(id, byId)).toBe("Zercher carry");
    expect(resolveExerciseName(BENCH)).toBe(
      "Barbell Bench Press - Medium Grip",
    );
  });
});

describe("recent exercises", () => {
  it("follow what was added to workouts, newest workout first", async () => {
    const { own, actions, writer, write, read } = await setup();
    expect((await read()).recentIds).toEqual([]);

    const first = nextId();
    await write(async (tx) => {
      await writer.createWorkout(tx, first, {
        title: "W",
        startedAt: "2026-12-01T10:00:00.000Z",
      });
      await actions.addExercise(tx, first, SQUAT, {
        entryId: nextId(),
        setId: nextId(),
      });
    });
    expect((await read()).recentIds).toEqual([SQUAT]);

    await write((tx) =>
      actions.finishWorkout(tx, first, "2026-12-01T11:00:00.000Z"),
    );
    const second = nextId();
    const custom = nextId();
    await write(async (tx) => {
      await createCustomExercise(own, tx, custom, emptyDraft(), "Sled push");
      await writer.createWorkout(tx, second, {
        title: "W",
        startedAt: "2026-12-03T10:00:00.000Z",
      });
      await actions.addExercise(tx, second, custom, {
        entryId: nextId(),
        setId: nextId(),
      });
    });
    expect((await read()).recentIds).toEqual([custom, SQUAT]);
  });
});
