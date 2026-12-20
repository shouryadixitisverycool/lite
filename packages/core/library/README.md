# Seeded exercise library

`exercises.json` is the read-only reference catalog shipped inside the app.

## Source & License

- **Upstream repository:** [yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db)
- **License:** Public Domain ([The Unlicense](https://github.com/yuhonas/free-exercise-db/blob/main/LICENSE))
- **Pinned commit:** `a304abf2afcf2d2e89db658431f2a1ae52b5ebf1`
- **Data only — no images:** Per [`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#exercise-library), this repo ships only the structured text data (names, muscles, equipment, kinds, instructions) and never commits upstream exercise photos.

## Regenerating

```bash
node scripts/build-exercise-library.mjs && pnpm format
```

To verify the checked-in file matches the generator against a local snapshot or upstream:

```bash
node scripts/build-exercise-library.mjs --check
```

## Rules for changing `exercises.json`

From [`docs/sync/data-model.md`](../../../docs/sync/data-model.md#seeded-exercise-library):

1. **Never change or reuse an `id`.** Every `id` is `uuidv5(NS_LIBRARY, freeExerciseDbId)` and is fixed forever so synced workout history stays valid across app versions.
2. **Never remove an entry.** To hide an exercise from pickers without breaking old workouts, add its upstream `free-exercise-db` source ID to `HIDDEN_SOURCE_IDS` in [`scripts/build-exercise-library.mjs`](../../../scripts/build-exercise-library.mjs), bump `LIBRARY_VERSION`, and regenerate (`node scripts/build-exercise-library.mjs && pnpm format`).
3. **Bump `LIBRARY_VERSION`** in `scripts/build-exercise-library.mjs` (top-level `libraryVersion` integer) whenever `exercises.json` changes.
4. Names, muscles, equipment, and instructions may be corrected in place without changing `id`.
