# Seeded exercise library

`exercises.json` is the read-only reference catalog shipped inside the app.

## Source & License

- **Upstream repository:** [yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db)
- **License:** Public Domain ([The Unlicense](https://github.com/yuhonas/free-exercise-db/blob/main/LICENSE))
- **Pinned commit:** `a304abf2afcf2d2e89db658431f2a1ae52b5ebf1`
- **Data only — no images:** Per [`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#exercise-library), this repo ships only the structured text data (names, muscles, equipment, kinds) and never commits upstream exercise photos.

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
4. Names, muscles and equipment may be corrected in place without changing `id`.

## Per-side exercises

`"sides": 2` marks an exercise whose weight and reps you log per side, so volume counts each set twice. The key is there only when it is 2. Without it, an exercise counts once. An entry can override its exercise (see [per-side lifts](../../../docs/sync/data-model.md#per-side-lifts)).

`TWO_SIDED_SOURCE_IDS` in the generator lists all 188 of them by upstream source ID, out of 552 `weightReps` exercises. Read the upstream instructions before you add one, because names mislead. `exercises.json` leaves them out. `Incline_Bench_Pull` is filed under barbell but uses a dumbbell in each hand, and `Seated_Triceps_Press` is one dumbbell held in both.

| Counts twice | Counts once |
|---|---|
| A dumbbell or kettlebell in each hand, lunges and squats included | One weight in both hands: goblet squat, pullover, two-handed overhead extension |
| One arm or leg lifting its own load, then the other: one-arm rows, single-leg extensions, one-arm landmine presses | Barbell, EZ bar and machine lifts done with both arms or both legs, and barbell lunges and split squats |
| A separate cable in each hand, such as crossovers | One cable or attachment pulled with both hands |

It is never 4, so dumbbell lunges are 2. One weight in both hands counts once even on one leg, such as a kettlebell pistol squat. When the instructions leave it unclear, leave the exercise off. These are off for that reason:

- Side bends, bent presses, single-kettlebell windmills, Turkish get-ups, one-arm overhead squats and the one-arm side deadlift. The torso or the whole body does the work around one weight.
- `Cable_Chest_Press`, `Incline_Cable_Chest_Press` and `Seated_Cable_Shoulder_Press`. The instructions don't say whether the two handles share a stack.
- `Kettlebell_Dead_Clean` and `Kettlebell_Hang_Clean`. The instructions never say whether one hand or both hold the bell.
- `Circus_Bell`. Both hands clean it off the floor on every rep, and only the press is one arm.

Changing the list changes the volume of every past set of that exercise that has no override, for the user and their friends, as soon as they update the app.
