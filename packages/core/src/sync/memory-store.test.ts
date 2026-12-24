import { describe, expect, it } from "vitest";
import type { Uuid } from "../protocol/types.ts";
import { MemorySyncStore } from "./memory-store.ts";
import { createLocalWriter, type StoredWorkout } from "./store.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-000000000099";

function makeWorkout(
  id: Uuid,
  ownerId: Uuid = SAM,
  title = "Push",
): StoredWorkout {
  return {
    id,
    ownerId,
    updatedAt: "2026-12-15T09:00:00.000Z",
    title,
    notes: null,
    startedAt: "2026-12-15T09:00:00.000Z",
    finishedAt: null,
    routineId: null,
    source: "app",
    private: false,
    syncError: false,
  };
}

describe("MemorySyncStore transactions and overlay", () => {
  it("rolls back every table, metadata, outbox, syncErrors, nextSeq and watchInbox on throw", async () => {
    const store = new MemorySyncStore();
    const writer = createLocalWriter({ ownerId: SAM });

    const w1: Uuid = "0193c8a1-0000-7000-8000-000000000101";
    const e1: Uuid = "0193c8a1-0000-7000-8000-000000000102";
    const s1: Uuid = "0193c8a1-0000-7000-8000-000000000103";
    const p1: Uuid = SAM;
    const ce1: Uuid = "0193c8a1-0000-7000-8000-000000000104";
    const rf1: Uuid = "0193c8a1-0000-7000-8000-000000000105";
    const r1: Uuid = "0193c8a1-0000-7000-8000-000000000106";
    const bw1: Uuid = "0193c8a1-0000-7000-8000-000000000107";
    const rx1: Uuid = "0193c8a1-0000-7000-8000-000000000108";
    const msg1: Uuid = "0193c8a1-0000-7000-8000-000000000109";

    await store.transaction(async (tx) => {
      await tx.setMetadata({
        cursor: "c1",
        firstSyncDone: true,
        lastProtocolVersion: 1,
      });
      await tx.upsertProfile({
        id: p1,
        displayName: "Sam",
        weightUnit: "kg",
        privateByDefault: false,
        updatedAt: "2026-12-15T09:00:00.000Z",
        syncError: false,
      });
      await writer.createWorkout(tx, w1, {
        title: "Committed",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, s1, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: "2026-12-15T09:05:00.000Z",
      });
      await tx.upsertCustomExercise({
        id: ce1,
        ownerId: SAM,
        updatedAt: null,
        name: "Cable Row",
        kind: "weightReps",
        equipment: null,
        primaryMuscles: [],
        secondaryMuscles: [],
        archived: false,
        sides: 1,
        syncError: false,
      });
      await tx.upsertRoutineFolder({
        id: rf1,
        ownerId: SAM,
        updatedAt: null,
        name: "Split",
        position: 0,
        syncError: false,
      });
      await tx.upsertRoutine({
        id: r1,
        ownerId: SAM,
        updatedAt: null,
        name: "Upper",
        folderId: rf1,
        position: 0,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
      await tx.upsertBodyWeight({
        id: bw1,
        ownerId: SAM,
        updatedAt: null,
        measuredAt: "2026-12-15T08:00:00.000Z",
        weightG: 75_000,
        syncError: false,
      });
      await tx.upsertReaction({
        id: rx1,
        ownerId: SAM,
        targetOwnerId: RIA,
        updatedAt: null,
        workoutId: w1,
        setId: s1,
        emoji: "👏",
        removed: false,
        syncError: false,
      });
      await tx.insertWatchInboxEntry(
        {
          msgId: msg1,
          setId: s1,
          side: null,
          ok: true,
          reason: null,
          handledAt: 100,
        },
        500,
      );
    });

    const before = store.snapshot();
    const rolledBackOpId: Uuid = "0193c8a1-0000-7000-8000-000000000199";
    const rolledBackMsgId: Uuid = "0193c8a1-0000-7000-8000-00000000019a";

    await expect(
      store.transaction(async (tx) => {
        await tx.setMetadata({ cursor: "c2", pendingPrRecompute: true });
        await tx.markRowSyncError("workout", w1, true);
        await tx.markRowSyncError("set", s1, true);
        await tx.upsertWorkout(makeWorkout(w1, SAM, "Edited"));
        await tx.upsertWorkout(
          makeWorkout("0193c8a1-0000-7000-8000-00000000019b", SAM, "New"),
        );
        await tx.deleteSet(s1);
        await tx.deleteEntry(e1);
        await tx.deleteCustomExercise(ce1);
        await tx.deleteRoutine(r1);
        await tx.deleteRoutineFolder(rf1);
        await tx.deleteBodyWeight(bw1);
        await tx.deleteReaction(rx1);
        await tx.appendOutbox({
          opId: rolledBackOpId,
          entity: "workout",
          rowId: w1,
          kind: "upsert",
          fields: { title: "Edited" },
          createdAt: 200,
        });
        await tx.deleteOutboxByRowIds([e1]);
        await tx.addSyncError({
          id: "0193c8a1-0000-7000-8000-00000000019c",
          opId: rolledBackOpId,
          entity: "workout",
          rowId: w1,
          code: "invalid",
          message: "nope",
          createdAt: 200,
        });
        await tx.insertWatchInboxEntry(
          {
            msgId: rolledBackMsgId,
            setId: s1,
            side: null,
            ok: true,
            reason: null,
            handledAt: 200,
          },
          1,
        );
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");

    expect(store.snapshot()).toEqual(before);

    // The rolled-back opId and watch inbox msgId must not be poisoned, and
    // nextSeq must not have advanced.
    const nextEntry = await store.transaction(async (tx) => {
      await tx.insertWatchInboxEntry(
        {
          msgId: rolledBackMsgId,
          setId: s1,
          side: null,
          ok: true,
          reason: null,
          handledAt: 300,
        },
        500,
      );
      return tx.appendOutbox({
        opId: rolledBackOpId,
        entity: "workout",
        rowId: w1,
        kind: "upsert",
        fields: { title: "Retry" },
        createdAt: 300,
      });
    });
    expect(nextEntry.seq).toBe(before.nextSeq);
    expect(store.getWatchInbox().map((r) => r.msgId)).toEqual([
      msg1,
      rolledBackMsgId,
    ]);
  });

  it("hides uncommitted writes from external readers and exposes them inside the transaction", async () => {
    const store = new MemorySyncStore();
    const w1: Uuid = "0193c8a1-0000-7000-8000-000000000201";
    const w2: Uuid = "0193c8a1-0000-7000-8000-000000000202";
    await store.transaction(async (tx) => {
      await tx.upsertWorkout(makeWorkout(w1, SAM, "Original"));
    });

    await store.transaction(async (tx) => {
      await tx.upsertWorkout(makeWorkout(w1, SAM, "InTx"));
      await tx.upsertWorkout(makeWorkout(w2, SAM, "Uncommitted"));
      await tx.setMetadata({ cursor: "mid-tx" });

      // Inside the transaction, reads see the overlay.
      expect((await tx.getWorkout(w1))?.title).toBe("InTx");
      expect((await tx.getWorkout(w2))?.title).toBe("Uncommitted");
      expect((await tx.listWorkouts(SAM)).map((w) => w.id)).toEqual([w1, w2]);
      expect((await tx.getMetadata()).cursor).toBe("mid-tx");

      // Outside readers still see committed state only.
      expect(store.getWorkout(w1)?.title).toBe("Original");
      expect(store.getWorkout(w2)).toBeNull();
      expect(store.listWorkouts(SAM).map((w) => w.id)).toEqual([w1]);
      expect(store.getMetadata().cursor).toBeNull();
    });

    expect(store.getWorkout(w1)?.title).toBe("InTx");
    expect(store.getWorkout(w2)?.title).toBe("Uncommitted");
    expect(store.getMetadata().cursor).toBe("mid-tx");
  });

  it("preserves Map insertion order across updates, deletes and delete-then-reinsert", async () => {
    const store = new MemorySyncStore();
    const a: Uuid = "0193c8a1-0000-7000-8000-000000000301";
    const b: Uuid = "0193c8a1-0000-7000-8000-000000000302";
    const c: Uuid = "0193c8a1-0000-7000-8000-000000000303";
    const d: Uuid = "0193c8a1-0000-7000-8000-000000000304";

    await store.transaction(async (tx) => {
      await tx.upsertWorkout(makeWorkout(a, SAM, "A"));
      await tx.upsertWorkout(makeWorkout(b, SAM, "B"));
      await tx.upsertWorkout(makeWorkout(c, SAM, "C"));
    });

    await store.transaction(async (tx) => {
      // Update b in place: stays between a and c.
      await tx.upsertWorkout(makeWorkout(b, SAM, "B2"));
      // Delete a, insert d, then re-insert a: a moves to the end after d.
      await tx.deleteWorkout(a);
      expect(await tx.getWorkout(a)).toBeNull();
      await tx.upsertWorkout(makeWorkout(d, SAM, "D"));
      await tx.upsertWorkout(makeWorkout(a, SAM, "A2"));
      // Delete and re-update a in the same tx: keeps its new tail position.
      await tx.upsertWorkout(makeWorkout(a, SAM, "A3"));

      expect((await tx.listWorkouts()).map((w) => [w.id, w.title])).toEqual([
        [b, "B2"],
        [c, "C"],
        [d, "D"],
        [a, "A3"],
      ]);
    });

    expect(store.listWorkouts().map((w) => [w.id, w.title])).toEqual([
      [b, "B2"],
      [c, "C"],
      [d, "D"],
      [a, "A3"],
    ]);
  });

  it("rolls back deleteRowsNotOwnedBy and resetSyncedRows cleanly", async () => {
    const store = new MemorySyncStore();
    const samW: Uuid = "0193c8a1-0000-7000-8000-000000000401";
    const riaW: Uuid = "0193c8a1-0000-7000-8000-000000000402";
    await store.transaction(async (tx) => {
      await tx.upsertWorkout(makeWorkout(samW, SAM, "Sam"));
      await tx.upsertWorkout(makeWorkout(riaW, RIA, "Ria"));
    });

    await expect(
      store.transaction(async (tx) => {
        await tx.deleteRowsNotOwnedBy(new Set([SAM]));
        expect((await tx.listWorkouts()).map((w) => w.id)).toEqual([samW]);
        await tx.resetSyncedRows(new Set());
        expect(await tx.listWorkouts()).toEqual([]);
        throw new Error("rollback prune");
      }),
    ).rejects.toThrow("rollback prune");

    expect(store.listWorkouts().map((w) => w.id)).toEqual([samW, riaW]);
  });

  it("enforces outbox opId uniqueness across committed, removed and re-added ops", async () => {
    const store = new MemorySyncStore();
    const op1: Uuid = "0193c8a1-0000-7000-8000-000000000501";
    const row1: Uuid = "0193c8a1-0000-7000-8000-000000000502";

    await store.transaction(async (tx) => {
      await tx.appendOutbox({
        opId: op1,
        entity: "workout",
        rowId: row1,
        kind: "upsert",
        fields: { title: "Old" },
        createdAt: 1,
      });
    });

    // Duplicate against committed outbox fails and leaves state untouched.
    await expect(
      store.transaction(async (tx) => {
        await tx.appendOutbox({
          opId: op1,
          entity: "workout",
          rowId: row1,
          kind: "upsert",
          fields: { title: "Dup" },
          createdAt: 2,
        });
      }),
    ).rejects.toThrow("Duplicate outbox opId");

    // Deleting then re-appending in one tx works; rolling back restores original.
    await expect(
      store.transaction(async (tx) => {
        await tx.deleteOutboxByOpIds([op1]);
        await tx.appendOutbox({
          opId: op1,
          entity: "workout",
          rowId: row1,
          kind: "delete",
          fields: null,
          createdAt: 3,
        });
        expect((await tx.listOutbox())[0]?.kind).toBe("delete");
        throw new Error("undo");
      }),
    ).rejects.toThrow("undo");

    expect(store.getOutbox()).toHaveLength(1);
    expect(store.getOutbox()[0]?.kind).toBe("upsert");
  });

  it("isolates stored rows from caller mutations", async () => {
    const store = new MemorySyncStore();
    const w1: Uuid = "0193c8a1-0000-7000-8000-000000000601";
    const input = makeWorkout(w1, SAM, "Original");

    await store.transaction(async (tx) => {
      await tx.upsertWorkout(input);
      input.title = "MutatedInput";
      const read = await tx.getWorkout(w1);
      if (read) read.title = "MutatedRead";
    });

    const out = store.getWorkout(w1);
    expect(out?.title).toBe("Original");
    if (out) out.title = "MutatedExternal";
    expect(store.getWorkout(w1)?.title).toBe("Original");
  });

  it("rejects stale tx handles after commit and after rollback without mutating committed state", async () => {
    const store = new MemorySyncStore();
    const w1: Uuid = "0193c8a1-0000-7000-8000-000000000701";
    const op1: Uuid = "0193c8a1-0000-7000-8000-000000000702";
    const op2: Uuid = "0193c8a1-0000-7000-8000-000000000703";
    const err1: Uuid = "0193c8a1-0000-7000-8000-000000000704";

    let committedTx:
      | Parameters<Parameters<typeof store.transaction>[0]>[0]
      | null = null;
    await store.transaction(async (tx) => {
      committedTx = tx;
      await tx.appendOutbox({
        opId: op1,
        entity: "workout",
        rowId: w1,
        kind: "upsert",
        fields: { title: "First" },
        createdAt: 1,
      });
      await tx.addSyncError({
        id: err1,
        opId: op1,
        entity: "workout",
        rowId: w1,
        code: "invalid",
        message: "e1",
        createdAt: 1,
      });
    });

    const stale = committedTx as unknown as Parameters<
      Parameters<typeof store.transaction>[0]
    >[0];
    await expect(
      stale.appendOutbox({
        opId: op2,
        entity: "workout",
        rowId: w1,
        kind: "upsert",
        fields: { title: "Leaked" },
        createdAt: 2,
      }),
    ).rejects.toThrow("after its transaction finished");
    await expect(
      stale.addSyncError({
        id: "0193c8a1-0000-7000-8000-000000000705",
        opId: op2,
        entity: "workout",
        rowId: w1,
        code: "invalid",
        message: "leaked",
        createdAt: 2,
      }),
    ).rejects.toThrow("after its transaction finished");
    await expect(stale.getMetadata()).rejects.toThrow(
      "after its transaction finished",
    );

    expect(store.getOutbox().map((o) => o.opId)).toEqual([op1]);
    expect(store.getSyncErrors().map((e) => e.id)).toEqual([err1]);

    // A later transaction can still use op2 (opIds set was not mutated).
    await store.transaction(async (tx) => {
      await tx.appendOutbox({
        opId: op2,
        entity: "workout",
        rowId: w1,
        kind: "upsert",
        fields: { title: "Valid" },
        createdAt: 3,
      });
    });
    expect(store.getOutbox().map((o) => o.opId)).toEqual([op1, op2]);

    // Stale tx after a rolled-back transaction also rejects.
    let abortedTx:
      | Parameters<Parameters<typeof store.transaction>[0]>[0]
      | null = null;
    await expect(
      store.transaction(async (tx) => {
        abortedTx = tx;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(
      (
        abortedTx as unknown as Parameters<
          Parameters<typeof store.transaction>[0]
        >[0]
      ).upsertWorkout(makeWorkout(w1)),
    ).rejects.toThrow("after its transaction finished");
  });
});
