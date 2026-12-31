# Achievements, recaps and boosts

How `@lite/core` works these out. The code is in `packages/core/src/achievements/` and `packages/core/src/sqlite/` (`achievements.ts`, `recap.ts`, `boosts.ts`).

All of it is computed from the workouts already in the phone's database, every time a screen asks. Nothing is stored and nothing new syncs. An imported Hevy history earns its past achievements because it is history like any other.

A workout counts once it is finished and has at least one completed set. One dated in the future by a wrong clock counts too, because leaving it out would make the answer depend on each phone's clock. Boosts do leave it out.

## Achievements

| ID | Name | Tiers |
|---|---|---|
| `weeks_trained` | Weeks trained | 10, 25, 50, 100, 200 |
| `week_streak` | Weeks in a row | 4, 8, 12 |
| `comeback` | Welcome back | Once, for the first workout after 28 days or more away |
| `workouts` | Workouts | 1, 10, 25, 50, 100, 250, 500, 1000 |
| `volume` | Total lifted | 12 t (a city bus), 80 t (a loaded Boeing 737), 420 t (the International Space Station), 2,800 t (a fuelled Saturn V), 10,100 t (the Eiffel Tower) |
| `distance` | Distance covered | 10 km, 42.195 km (a marathon), 100 km, 500 km, 1000 km |
| `records` | Records | 1, 10, 25, 50, 100, 250 sets with a PR |
| `triple_record` | Three records in one workout | 1, 5, 10 workouts with PRs on three or more exercises |
| `bench_press` | Bench press | 40, 60, 80, 100, 120, 140 kg, or 95, 135, 185, 225, 275, 315 lb |
| `squat` | Squat | 60, 100, 140, 180, 220 kg, or 135, 225, 315, 405, 495 lb |
| `deadlift` | Deadlift | 60, 100, 140, 180, 220, 260 kg, or 135, 225, 315, 405, 495, 585 lb |
| `overhead_press` | Overhead press | 40, 60, 80, 100 kg, or 95, 135, 185, 225 lb |
| `pull_ups` | Pull-ups in a set | 1, 5, 10, 15, 20 |
| `exercises_tried` | Exercises tried | 10, 25, 50, 100 |
| `whole_body_week` | Whole body in a week | 1, 10, 25, 50 weeks that train chest, back, shoulders, arms and legs |
| `trained_together` | Trained at the same time as a friend | 1, 10, 25, 50 workouts that overlap a friend's by 10 minutes or more. Anything longer than 6 hours is a forgotten Finish and doesn't count |
| `cheers_given` | Cheers given | 1, 10, 50, 100 reactions to friends' workouts or their sets |
| `cheers_received` | Cheers received | 1, 10, 50, 100 reactions to yours |

IDs are permanent. Never rename one, and never change what an existing tier asks for. New tiers and new achievements are fine.

Volume is weight x reps x `sides`, like everywhere else in `core` ([data-model.md](sync/data-model.md)), so a pair of dumbbells counts twice. The lift tiers use the weight as entered.

### What we leave out on purpose

Nothing counts days in a row, and nothing uses body weight, so no achievement pays for skipping rest or losing weight. The week streak stops at 12, because a 52-week tier would ask someone to train hurt in week 51. The long-term one is `weeks_trained`, which a week off never resets. `comeback` is there so that returning from an injury or a holiday is worth something.

### Same answer on every phone

- **Weeks are UTC, Monday to Sunday.** Two friends in different time zones would otherwise see different streaks for the same person. The streak on Home uses the phone's own calendar, so the two can differ by a week when someone trains close to midnight on Sunday.
- **The plates decide the unit.** Friends never see each other's kg or lb setting, so core reads it from the weight. A multiple of 0.25 kg is kilos. Anything else that sits on a half pound is pounds, except that a multiple of 0.1 kg has to sit on 2.5 lb. 100 kg and 225 lb earn the same tier, and 221 lb doesn't, even though it is heavier than 100 kg. Each workout is judged by its heaviest set of the exercise.
- **A few weights could be either.** Hevy exports 222 lb as 100.7 kg, and 181 lb typed in lite stores as 82.1 kg. Off a 2.5 lb step we read those as kilos, so some odd pound weights earn a tier early: 181 lb earns the 185 lb one, and Hevy's 222, 224, 403, 404, 487 and 584 lb earn the next one up, at most 8 lb early. Hevy's 312.5 lb is exactly 141.75 kg and earns the 140 kg tier the same way. The other way round, 60.1, 120.2, 123.6, 180.3 and 223.4 kg read as pounds and miss the kilo tier they passed. Loads in 0.25 kg steps are always right.
- **Social ones are yours only.** Your friends' friends and their workouts aren't on your phone, so you'd miss the cheers and shared sessions that involve them. A friend's list leaves these three out, because any number we showed would be wrong.
- **Private workouts count on your own phone only.** Friends don't have them, so your list on a friend's phone can be behind yours.
- A friend on a newer app can log a library exercise your app doesn't know. Until you update, its muscles don't count toward their `whole_body_week` on your phone.

### When to celebrate

Only finishing a workout reports something as new. Commit the finish (`finishWorkout` or `WatchRelay.finishWorkout`), and when it resolves to `true`, call `readAchievementsEarnedByWorkout` to work out the list with that workout and without it, returning the difference, the highest new tier per achievement. Imported and pulled history is on both sides, so it can't show up. Cheers a friend gave during the workout do count as part of it. A second tap on Finish returns `false`, so nothing is reported again. Until the first sync is done it returns nothing at all, because with half the history missing a hundredth workout looks like a first one.

### Editing and deleting

The list always matches the history that exists now. If you delete or edit the workout that earned a tier, the tier moves to the next workout that reaches it, or goes away if none does. Neither is announced. If a later workout then earns the tier again, finishing that one celebrates it, since it is the workout that got you there. The app has no way to resume a finished workout. If it gets one, finishing again would celebrate again.

An import lands in pieces. Finishing a workout while one is still running can celebrate a tier that later moves to an imported workout, so the import screen should hold celebrations until it is done.

`trained_together` and `cheers_given` can also reach a tier with no finish of yours, for example when your friend finishes after you. Those show up in the list without a celebration.

`readAchievements` answers during the first sync too, with whatever has arrived. Check `firstSyncDone` before showing the list as final.

Unfriending removes that person's workouts and reactions from the phone, so `trained_together` and the two cheers counts can go down. A friend making a workout private takes it off your phone too, so `trained_together` and `cheers_given` can go down then.

## Recaps

`readRecap` covers one calendar month or year for you or a friend, cut at local midnight on the phone. A workout belongs to the period it started in.

- A period still going is `partial`, and it is compared with the same stretch of the one before. At noon on 10 March that is 1 February to noon on 10 February.
- `previous` is `null` when there was no training before the period. `isFirst` marks the period with the first workout ever. Both can be wrong until the first sync is done, so `historyComplete` is false and `isFirst` stays false until then. A friend you just added is the exception: `historyComplete` is about your first sync, so theirs can be wrong for the few pages their history takes to arrive.
- An empty period has zeros and empty lists, and still has its comparison.
- `longestStreakWeeks` counts only weeks inside the period.
- `cheers` is `null` for a friend, for the reason above.

`readGroupRecap` returns the same thing for you and every friend, plus group totals, the days at least two of you trained, and who had the most of each thing. Members come in the owners order and not as a ranking. Your [private workouts](sync/social.md#private-workouts) are left out, your own totals included, so every phone names the same people.

## Boosts

`readBoosts` returns up to three true facts for right now, at most one of each kind, in this order:

| Kind | When |
|---|---|
| `best_week` | The last week with this much volume was at least 8 weeks ago, or there never was one and the first workout was at least 8 weeks ago. Either way, at least 4 of the last 8 had some volume |
| `milestone_near` | One more workout, record, exercise, rep, week or workout with a friend reaches the next tier, or a typical workout's volume or 5 km does. For a lift, 5 kg or less to go and trained in the last 28 days |
| `lift_near_record` | The best set of the last 28 days is within 3% of the all-time best by estimated one-rep max |
| `friends_trained_today` | A friend has a finished workout that started today, the same day the week strip uses |
| `recent_cheers` | Someone reacted to your workouts in the last 7 days |
| `longest_streak` | The current run of weeks, 4 or more, is longer than every earlier run |

They hold values and IDs, never sentences. It reads the whole history, so a screen should ask for it after it has drawn. The app doesn't show boosts right now.
