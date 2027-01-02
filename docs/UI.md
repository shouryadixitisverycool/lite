# UI

lite. Status: draft for review, 2026-12-15.

This file says how the app's screens behave. [LOOK.md](LOOK.md) has the rules for how they look: words and numbers, sizes, colours, space and which kit parts to use. [ARCHITECTURE.md](ARCHITECTURE.md) says how the UI code is laid out (the kit in `apps/mobile/src/ui/`, color tokens, no `Platform.OS` in screens), and the [sync protocol](sync-protocol.md) says what gets stored and sent. Behaviour here applies to iOS and Android. Lines marked "Android" or "iOS" are for that platform's kit files only.

The decisions come from a research pass over 15 workout apps: Flexify, Hevy and Kenko, which dixit named, plus Strong, Ischys, LiftLog, LibreFit, Alpha Progression, GymMane, Setgraph, Liftin', Gravl, Fitbod, Liftosaur and JEFIT. App names below say where an idea comes from.

The goal is an app that's minimal and still powerful. Two things decide most cases. Logging a planned set takes one tap. The network is never on the path of logging (see ARCHITECTURE.md, "Local-first logging").

## The set row

Every app in the research shows the same row: last time's values greyed out, and a check to accept them. lite does the same.

- Each row shows the set number (or "W" for a warm-up, an arrow down for a drop set, "F" for failure), weight, reps and a check button.
- The number of the set in the deck has a box and a caret. It opens the set types, so changing one takes two taps. Every other number opens them too, but looks plain, so normal sets stay quiet. Holding a number moves to the next type. The touch area is 48 wide and as tall as the row, and ends where the values start.
- "Add set" adds a normal set in one tap. The caret beside it, or holding "Add set", picks another type first. A warm-up goes before the first working set you haven't done (`addIndex`). A drop goes on the working set you logged last (`dropTarget`). A timed exercise has no Drop, here or in a set's menu. The rest go at the end.
- Tapping a set's number opens its menu beside it (`SetMenu`), under the number or over it when there's no room under it. The types are in one row, each with its mark, and a line under them says what the current one means. Changing the type leaves the menu open, so you see what it did and can take it back. Going back from Drop also brings back a split set's right side. "Add drop" and the bin close it. The menu behind the caret beside "Add set" has the same row, and picking a type adds the set and closes it. A routine's sets have the same two menus.
- Where you pick a type, each one has its mark and its name (`typeActions` in `apps/mobile/src/workout/set-type.tsx`). A set's menu has a few words on the type it has now, and a screen reader hears them for each. Nothing explains them anywhere else.
- If the field is empty, the row shows a greyed hint. The first working set's hint is last time's first working set. Every later one's hint is last time's set at the same place, weight and reps, as long as the working set above it has the weight it had last time. So after 5 × 7, 5 × 10, 5 × 7 last time, a third set at 5 is greyed as 5 × 7, and last time's 60, 62.5, 65 comes back too. Where last time's weight changed, every working set above has to match, or a set that matches by chance would send you back down. When the set above has another weight than last time, or last time had fewer sets, the hint repeats the set above, so going up on set 1 never sends set 2 back down. "Add set" moves the deck to the new set. Warm-ups follow warm-ups the same way, and working sets line up with working sets, so adding a warm-up never changes the sets after it (`hintFor`). A first warm-up with none last time to go by has no hint, because a working weight is too heavy to warm up with. Tapping the check logs the hints. A planned set costs 1 tap. In Strong an empty set costs 7 taps, and in Hevy 11.
- `completeSet` in `core` fills empty weight and reps, or a timed set's empty time, from the hint before it writes, each field on its own, using the injected `LookupPreviousPerformance` (its doc comment has the rule for "last time"). The watch's `setDone` calls it, and the state item's `upcoming` list carries these values to the watch, flagged so the watch can grey them. The phone app has its own `completeSet`, which fills from the hint its row shows. The watch always takes last time's set with the same number. It ignores a different weight today, leaves a set empty when last time had fewer sets, and counts warm-ups in that number, where the phone lines working sets up with working sets.
- An exercise logged as one time (kind `duration`, like Plank) shows and logs that time instead of weight and reps. With no weight to compare, a later set's hint is always last time's time at the same place, or else what the set above shows (`timeHint`). See "Timed sets".
- If reps are still empty after the fill and the exercise is counted in reps (`weightReps`, `repsOnly`, `weightedBodyweight`, `assistedBodyweight`), `completeSet` throws `RepsMissingError` and writes nothing. The phone says "Add reps first". 0 reps is a value and logs. Timed sets need a time above zero the same way: `completeSet` throws `TimeMissingError`, and the phone says "Add a time first". The phone and the watch share both checks (`assertSetLogged` in `core`). Exercises with a distance or with weight and time, and an exercise whose kind the device doesn't know, log without reps.
- A set and its drops are one row under one number, like "70 × 8 ↓ 60 × 8 ↓ 50 × 8". Each drop is still its own row in the data, with the type `drop`, and belongs to the set above it (`groupSets`). When the line is full the values wrap. They never shrink or get cut off.
  - An arrow down beside the check adds a drop, in one tap. It's on the set you logged last, also when that exercise has closed. Any other set has "Add drop" in its menu. A warm-up and a timed set have neither.
  - The new drop is greyed in the line and opens in the deck. Its hint is last time's drop at that place, or else the next weight down (`nextLighter`): the next dumbbell, one slab off a stack, or 10 kg or 20 lb off a bar, and from an empty bar the next bar down. From a weight your bars and plates can make, it goes down to another one they can make. Equipment the app doesn't know steps down by 2.5 kg or 5 lb once it's at 20 kg or 45 lb. An assisted lift gets more help, which is a lower number below 0. Above 0 it could be help or added weight, so it takes last time's drop after the same weight, or else repeats the number. From 0 it also takes last time's drop after a 0. Its reps are last time's, or else the ones above it. The next set skips the drops and starts from the last set's own weight.
  - Tapping a value opens it in the deck, with a line under it. The boxed number then opens that drop's menu, to change or delete it alone. Holding a value opens its menu too. For a set with drops, and for each drop, the menu says which one it's for. Once one of them is logged, those still open are greyed, and a logged one's label ends in "logged". The check logs the first one still open, and with all logged it unticks the last.
  - A set and its drops count as one set everywhere lite counts sets: the header, the closed exercise, the summary, Home, recaps, friends, the leaderboards and routines. The open workout and Home don't count a split set as done until both its sides are, also when a drop under it is logged (`countDone`). In the deck's marks each drop is a short mark. Volume, reps and records count every drop. History still lists each drop on its own line.
  - Deleting a set keeps its drops: the first one takes its place. Finish does the same when a drop was logged but its set wasn't. A set with drops can't become a warm-up.
- The row has no date and no second set of numbers for last time. The greyed hint carries them. A screen reader hears ", preset" after a hint's numbers. With one number filled in, only the other is grey, and it hears ", weight preset" or ", reps preset".
- The set open in the deck below the list has an `ink` outline (Alpha Progression's current-row tint, restyled in UI v1). The outline sits over the row, 4 clear of the set number's box and the check box, so selecting a set moves nothing. The check box is 40 and its touch area 48.
- After a set, the deck goes to the first unlogged set of the same exercise. After an exercise's last set, it goes to the next exercise below with unlogged sets, and from the bottom back up to the first one you skipped. Reopening the workout goes on from the set you logged last. Tapping a closed exercise or a set opens that one, and a tap on a set holds until you log it. An open exercise stays open when you move it, untick or delete a logged set in it, or another phone logs a set elsewhere. With every set logged, the deck stays where it is (`deckTarget`).
- One exercise is open at a time, and it opens and closes like a drawer. Opening another one closes the first in the same movement. A second tap on the open one's name closes it, so every exercise can be closed. The deck keeps its set then, and logging goes on as before. The chevron points up while an exercise is open, and turns with the drawer. An exercise's details are the first line of its menu.
- A logged set's check is the accent colour. See "Accent and ink" for what else is.
- A logged set that set a record shows a PR mark: a small accent square with an up arrow. Only a logged set can carry it.
- The line under the workout's name (`header-status.tsx`) has a clock and the time, a small ring and the sets ("5/10"), and a lock while the workout is private. The ring fills with the accent on a `line` track, and the icons and text are `muted`. Everything on it grows with the text. A screen reader hears one sentence: "24 minutes, 5 of 10 sets done, private".
  - From an hour the time is "1 h 05", with two digits for the minutes. Every time under 10 hours takes the width of "59 min", so the sets don't move as it counts.
  - Without sets there is no ring and no count, and the sentence says "no sets yet".
  - Where the line doesn't fit beside Zen and Finish, which is below about 406 wide at normal text size, it goes under them, across the screen.
  - The ring turns to its new place in 250 ms. With "Remove animations" on it's there at once.
- When sync has trouble, the line with the time and the sets says so. See [The connection](#the-connection). UI v1 dropped the Material 3 wavy indicator.
- A set type the app doesn't know, logged by a friend on a newer app, shows as "Set".

## The running workout's menu

The button at the header's right end opens it as a popover, from the top:

- Exercise, with a small grey "+ Note" beside it. An empty workout has its own Add exercise button in the list, so there the menu has only "+ Note".
- "+ Note" opens a text box under Exercise, and saves when you leave the box or the menu closes. After that a button beside Exercise shows the note's first line. The note isn't on the page.
- Friends, with how many train now ("2 training"). It says nothing when nobody does, or while that may be out of date.
- Who can see the workout, and a bin that discards it after asking.

## Accent and ink

[LOOK.md](LOOK.md) says what each is for. This is where they go. In Lite, the default theme, `accent` (`palettes.ts`) is orange. `ink` is near black in light mode and near white in dark. Each theme changes the colours and none of the jobs.

- Accent: a screen's main button, logged sets and records, trained days, progress bars, charts, your side of a comparison, your own avatar, rest, the live dot, and the docked bar's selected tab. The floating bar's button is accent too.
- `ink`: selected chips, switches, checkboxes in pickers, focused fields, the set you're on, the deck's big check before you log, the number pad's Done, the plates on the flat bar, and the rings around the chosen themes.
- The pill of a segmented control is neither. It's `surface` on a `secondary` track in light mode and a lighter grey in dark (`pillColor`), so a row of choices stays quieter than the chart or list it changes. The chosen label is `text` and the others are `muted`.
- 3D equipment and people have their real colours in every theme: competition colours for plates and kettlebells, steel for bars. The floor, shadows and worked muscles come from the theme. Where the accent is too close to someone's body colour, their muscles light up in a lighter accent (`heatOn`). Buttons and text on top of the 3D are still ink and accent.
- On Lite's light background the accent's contrast is about 2.6 to 1. Text and icons on the accent use `onAccent`, which is dark in some themes and light in others. Two things turn that around, with the accent on `onAccent`: the large label on Zen's main button and the plate of an achievement you just reached.
- On Routines, Start is accent for whichever routine shows. While a workout runs it's secondary, because that workout is the one to go on with. An empty folder has New routine there instead.
- `themes.test.ts` checks the contrast of every pair the app draws, for each theme in both modes. A new theme has to pass it.

## Routine and folder menus

- A routine's menu opens beside its three dots, with Edit, Duplicate, Folder and a bin. The Folder pill shows the folder it's in and opens the list of folders under it in the same card. A folder's menu is only as wide as Rename and its bin. Rename turns the card into a name field, and New folder opens the same field beside its button. All three come from `useRoutineMenus` in `apps/mobile/src/routines/routine-menus.tsx`, which any page and button can use.
- The menu follows the list. When another phone moves the routine, the pill says so, and when its routine or folder is deleted, the menu closes.

## When something fails

- When a full page's first read fails, the page says what failed and has "Try again", with no alert (`failsOnPage` on the read hooks). A screen reader says the heading. The workout list has its own reader and still alerts, and the routine editor sends you back to open it again. If the page already has data, it stays and an alert reports the failure. Leaderboards is the exception, see "Friends screen". A section inside a page always uses the alert.
- A friend or a workout opened from an alert or a link may not be on the phone yet. The page says it's loading, and calls it gone only after a sync has worked. If sync can't bring it, the page says why, with "Try again" where that helps, and opens it as soon as lite syncs.
- If the database can't be opened, one screen says to restart, update and check free space. It warns that clearing lite's data or uninstalling deletes workouts that haven't synced.

## The connection

When sync has trouble, the app says what's wrong in the same words and with the same icon everywhere. `connection-text.ts` in `apps/mobile/src/sync/` has the words, and "What the app says" in [sync-protocol.md](sync-protocol.md#what-the-app-says) has the delays.

- What fixes itself is grey. It says so for 4 s and then leaves its icon. What needs you is red and keeps its words. "Everything is synced" shows for 2 s once the trouble is over.
- A tap opens a sheet with what's happening, what's safe on this phone and one button, where pressing it helps. The sheet follows the connection while it's open.
- On Friends, Routines and Home the words take the title's place, and the icon is on the right. Routines only shows what needs you, because nothing else there depends on the server.
- On Settings the line under your name says it, and the icon stays on your picture. Then the line says when sync last worked. Large text wraps there.
- In a workout the whole sentence has the line under the workout's name to itself for 4 s. After that the time and the sets are back. When two words don't fit beside them, the count of sets goes first, then the time. The line is always one line high, so the sets never move.
- Pull to refresh says why it failed at once. Leaderboards and a friend's pages only speak up then, until you leave the page.
- On the screens that show it, a screen reader hears each change once, and again after a failed pull to refresh.

## Large text

Every screen has to work at Android's 1.3x and 2x text, on a phone 320 wide too:

- Let content wrap, stack or scroll. `useLargeText()` in `apps/mobile/src/ui/large-text.ts` says when to change a layout. Don't compare with 1.3 yourself, because Android reports slightly less than that for its 1.3x setting.
- A box with text in it gets a `minHeight`, not a `height`. When a size has to follow the text, multiply it by `useTextScale()`.
- Drop `flex: 1` in the large style and use `flexGrow` and `flexShrink`. Adding `flexBasis: "auto"` after `flex: 1` doesn't undo its equal widths.
- Don't cap the text. The exceptions are text that is already very large or has one fixed line. The tab bar's labels stop at what fits a quarter of the width. The closed deck's buttons stop at 1.3x, or they'd push the check off the card. So do the minutes on the rest ruler, which have a fixed space between them. The number on the bell stops at 1.15x, or it'd cover the bell.
- Changing the text or display size restarts Android's activity. `react-native-screens` is patched (`patches/`) so it still notices closing screens after that. Without it, closing a screen that has both a back arrow and a header button can crash. Drop the patch once a stable release attaches its listener to the new surface.

## Navigation bar

Workout, Routines, Friends and Settings have a bar at the bottom. Every other screen hides it. "Themes and bottom bar" in Settings offers two:

- **One UI**, the default. A pill with the four icons, floating over the screen, and a separate accent button. That one is the start button, below, so Home has none of its own. The in-progress bar floats above the pill as a card. On a screen with no tabs the same card floats alone at the bottom. It has an up arrow there, but not above the pill, where the button already goes back to the workout. Icons have no visible labels, so each keeps its name for screen readers. While the keyboard is up the pill and the button hide, and the in-progress bar docks at the bottom of the window, behind the keyboard, so the field you type in gets the room.
- **Material.** Docked under the screens, with a label under each icon. The in-progress bar sits on top of it.

### The start button

With One UI it sits beside the pill on all four screens. With Material it's pinned at the bottom of Home, with words in place of an icon ("Start Push day", "Choose a workout"). Both use `useStartButton` in `apps/mobile/src/workout/start-button.tsx`.

| When | A tap | Icon |
|---|---|---|
| A workout runs | Goes back to it | A return arrow |
| One routine planned today is still to do | Starts it | Play |
| Several are still to do | Opens the drawer | Play |
| None planned, or all of them done | Opens the drawer | Plus |

- Holding it opens the drawer too, except while a workout runs. Then a hold does what a tap does.
- A routine is done once you finish a workout from it today. "Today" is the phone's own day, as in "Routines".
- The drawer has the routines still to do today, then the others, then "Empty workout". The others start with the one finished longest ago. The ones you never did come after that, then the ones you haven't done in the three weeks before your latest routine, and at the end the ones you did today (`planStart` in `apps/mobile/src/workout/start-plan.ts`).
- The top one of the others says "Up next" when nothing is left for today and you've finished a routine before.
- With no routines, the drawer has "New routine" and "Empty workout".
- The button has no icon and takes no tap until the first read lands. It never changes under a finger: it does what it showed when the finger landed.
- The icons shrink and grow into each other. With reduced motion they swap at once.
- A screen reader hears what a tap does, like "Start Push day" or "Choose a workout, 2 planned today", and has the drawer as an action when a tap would start a routine.

A tab screen ends its list with `useTabRoom()`, which is how much the floating bar covers, so the last row scrolls clear of it. Any other screen ends its list with `useListEnd(padding)`, which adds what the card covers. What's pinned to the bottom of such a screen only needs its bottom inset, which already has the card in it.

The title in a screen's header grows with the system text size, on Android too (`header-title.android.ts`). It has one line, so on Android it stops growing where it would be cut off. Give a screen its title with `ScreenTitle` in `apps/mobile/src/ui/screen-title.tsx`.

Android's own bar with Back, Home and Recents follows the app's theme, not the phone's mode. `<NavigationBar color>` takes the colour the app draws behind it. The docked tab bar and the in-progress bar each set their own, and the lowest one on the screen counts. Otherwise it's the screen's: the background, or what `<ScreenNavigationBar color>` says, such as `surface` under the workout's open deck and the accent in Zen. Under the closed deck, which floats, it's the background. The strip under the buttons gets that colour at 80%, and the buttons turn dark or light, whichever reads better on it. With gestures there's no strip. A sheet is a window of its own, and there Android picks a plain light or dark strip.

## How you do it

How you do an exercise is a setting of the exercise, built-in or custom. You change it with Edit at the top of the exercise's page (`src/app/exercises/edit.tsx`), or [while you edit a routine that has it](#editing-a-routine). A running workout follows it. An exercise's menu there shows your answer and opens that same Edit page, but nothing beside the sets changes it, because there you only log. It follows you to your other devices, and friends never get it.

- The question is "How you do it", with a card and a picture for each answer (`src/workout/done-as.tsx`):

  | Card | Under it | New sets | An even set's volume |
  |---|---|---|---|
  | Both sides together | Like a barbell. Counts once. | Even | ×1 |
  | The same on each side | Like two dumbbells. Counts twice. | Even | ×2 |
  | Left, then right | You log each side. | Split | ×2 |
  | One side only, then Left or Right | Counts once. | One side | ×1 |

- An exercise without weight times reps, like reps-only, has no volume. It leaves out "The same on each side" and what counts how often. Timed and distance exercises don't have the question, so a built-in one has no Edit.
- A built-in exercise's Edit has only this question. A custom one has it in its form, and a new one can start with any answer.
- Until you pick, the answer comes from what you did last: split sets if you ended on one, and the count you last used. So nothing changes for exercises you already do. One-sided sets don't say, because Finish also makes them out of half-done ones.
- Saving without tapping a card saves no answer. Tapping the lit one does.
- A new answer goes for exercises you add from then on, and for the sets in a running workout with nothing logged. It never changes a logged set or a finished workout. The count is one number for the whole exercise in a workout, so once a set is logged that workout keeps the old one. A message says so if that changes what the sets still to do count for.
- A routine's planned split wins. Its even sets don't count as a choice, because a plan from before split sets has only those.
- History has the controls to correct one finished workout: a pill above each exercise's sets, "×1" in outline with a whole person or "×2" filled in ink with a person split down the middle.
  - A tap opens a sheet, "Volume counts", with two cards: Once and Both sides. Each does the sum with a logged set, like "20 × 8 × 2" and "320 kg". Holding the pill switches without the sheet, with a tick, and a screen reader says the new choice. With large text the cards stack and scroll.
  - It never says "per side" or "one side", which on a barbell reads as the plates on one end.
  - Only a lift whose volume is weight times reps has the pill, so not assisted, reps-only or timed ones.

## Split sets

A split set has a left and a right side, each with its own weight, reps, check, time and rest. You do one side at a time, and either can go first.

- In a workout, sets are split because [the exercise is](#how-you-do-it). The deck has two buttons, L and R, with the side it logs filled (`src/workout/side-switch.tsx`). A one-sided set shows its one letter there, and an even one shows nothing.
- Timed and distance sets and drops stay even.
- A new set is like the one before it while that one is still to do, so a routine's plan carries on. After that it follows the exercise (`nextLayout` in `src/workout/parts.ts`).
- The row has both sides, left first, under one number: "L 20 × 8 ✓ R 18 × 7". The small check, in ink, is on a side you logged while the other is open. The row's check logs the side in the deck, or else the side that's next. It turns to the accent once both sides are done, and then unticks the one you logged last.
- Tapping a side opens it in the deck. A screen reader has "Log the left side" or "Untick the left side" as an action on each.
- A side's hint follows the same rule with the same side of the set above it and of last time (`hintOn`), so one side can repeat today's new weight while the other follows last time. After an even set, both sides take its numbers.
- After one side, the deck goes to the other side's first open set (`nextPart` in `src/workout/parts.ts`). Once both sides are done, a drop under the set comes first, also after you leave the workout and come back. So you alternate, and the side you started with goes first in every set.
- A set counts as done once both sides are. Finish keeps a set with one side done as a one-sided set, and its sheet says so first.
- A record shows on the side with the better lift.
- "Rest timer" has how two rests work.

## Planning sets in a routine

- Typing a weight, reps or a time in the first set of a type fills that column in the later sets of the same type, on every keystroke. A warm-up never fills working sets. Turn set 1 into a warm-up and set 2 leads the working sets.
- A field you typed in yourself is never overwritten, even if you made it equal or cleared it. Weight, reps and time are tracked apart.
- A saved routine has no record of what was typed, so a field follows only if it's empty or equal to the first set of its type.
- "Add set" adds a normal set with the last set's numbers, or after drops, the numbers of the set above them. After a normal set, it follows the first normal set if that one did, or if that one is the first. After any other type, it follows the first normal set only where it's empty or equal to it.
- Removing a set or changing its type changes no numbers. If the first set of a type goes, the next one takes over, and fields that typing had filled follow it.
- An exercise of kind `duration` has one field per set, Time. Digits fill from the right as in the workout, so 1, 1, 0 is 1:10, and the longest time is 24 hours. An empty one is fine. The kinds with a distance, or with weight and time, have no field for those.
- A set can be split into a left and a right side, each with its own weight and reps. The right side of the first set copies the left as you type, until you type in it. Later sets follow the first one side by side.
- An exercise you do [left, then right](#how-you-do-it) starts with its sets split when you add it. If any set of an exercise is split here, the workout starts all its sets as planned. If none is, [the sets start the way you do the exercise](#how-you-do-it). Splitting a set also splits the later ones, and joining joins them. A drop set stays even, and so do timed and distance sets.
- The rule is `typeInSet`, `addSet`, `removeSet`, `changeSetType`, `splitSets` and `planFor` in `apps/mobile/src/routines/logic.ts`.

## Editing a routine

- Add exercises and Save sit in a bar at the bottom, in reach of a thumb. The header has only back and the title. With the keyboard up on a screen under 700 tall, the bar hides so the sets keep the room. Large text stacks its two buttons.
- Folder and rest are one chip each, showing the current value. The folder chip opens a card beside it with every folder and New folder, which turns the card into a field for the name.
- The days a routine is planned for are seven toggles in a row, Monday first, all off by default. They sit under the folder chip and not in a sheet: a sheet would cost two more taps, and the row already shows what's picked.
- A note is a small grey "+ Note" until it has text. Then its field shows.
- An exercise's card has its name, the rest chip, its note, and its sets. The dots and the rest chip open one sheet, laid out like the exercise menu in a workout: the rest dial, "Move exercise" with its place, like "2 of 5", and a bin that removes it. The bin doesn't ask, since nothing is saved until Save.
- "Move exercise" opens [the list that puts them in order](#putting-exercises-in-order). With one exercise it isn't there.
- "How you do it" in that sheet shows [your answer](#how-you-do-it) and opens the question in its place (`src/routines/done-as-sheet.tsx`). A pick changes the exercise's planned sets behind the sheet at once. The answer is the exercise's, so it goes for every workout and routine from Save on, but other routines keep their planned sets. Discard drops it, and picking the answer it had saves nothing. Tapping the answer it's already on leaves the plan alone. A line under the answers says how the sets here are planned, because that can differ. The arrow at the top and Android's back go to the exercise's menu.
- Joining two sides keeps the left's numbers. If the right had others, a line says so at once, and they come back when you split again, for as long as the editor is open. A number that only copied the left takes what the left has by then.
- The minus next to "Add set" removes the last set. Tapping a set's number changes its type or removes that set, and a caret on the number says so. The caret beside "Add set", or holding "Add set", adds a set of another type: a warm-up under the ones at the top, the rest at the end. No row has its own remove button, because it would sit next to the reps field, where a slip deletes numbers.
- The menu behind a set's number also has "Split left and right", or "Join left and right". The menu stays open for it, so you see what it did. A split set is two lines beside one tall number, with a small L or R in the weight field. The next key goes through the left side and then the right.
- On Android the number keyboard's next key goes from weight to reps, then to the next set. The iOS number pads have no such key. The list scrolls a field into view when it gets focus, when the keyboard opens and when a note grows. A long note scrolls inside its own field.
- A refused Save plays the reject haptic, closes the keyboard, marks each field and scrolls to the first one's exercise. A problem with no field, like a routine that's too large, shows in the bottom bar.

## Putting exercises in order

- The routine editor and the workout share one list (`src/workout/order-sheet.tsx`), opened from "Move exercise" in an exercise's menu. The exercise you came from is filled with ink.
- Drag an exercise by its two lines, or hold it anywhere. It follows the finger, the others make room, and near an edge the list scrolls. Each one says its sets and its note, so an exercise that's there twice has two different rows.
- A superset is one block with a handle of its own that moves them together. The ones in it only change places among themselves.
- Every time you let go it counts: the workout saves it, and the routine keeps it until Save. The arrow at the top and Android's back go to the exercise's menu. A tap outside or a drag down closes it all.
- A screen reader has "Move up" and "Move down" on each row and says the new place.

## Entering weight and reps

Hevy uses the system keyboard here, and it's the weakest part of Hevy. In lite you load the weight by hand, in 3D, across the full width above the numbers.

### Loading the weight: `LiftStage`

What you load depends on the exercise's equipment (`rigFor` in `src/iron/load.ts`):

| Equipment | What you see | By hand | With a tap |
|---|---|---|---|
| Barbell, EZ bar, unknown | The whole bar with both loaded ends, and a tray of plates under it | Drag a plate on, or pull one off either end | A plate in the tray goes on. A plate on the bar comes off. The bar's label swaps the bar |
| Bodyweight, dips, pull-ups | You, doing the exercise | Turn yourself | Added weight is typed: tap the number |
| Dumbbell, kettlebell, ball, band | One in front, the rest on a shelf | Slide the shelf | Minus and plus, or one on the shelf |
| Machine, cable | A weight stack with a pin | Drag the pin | Minus, plus and the small add-on weight |

- A drag that starts on a plate, the shelf or the pin moves that. One that starts anywhere else turns the equipment (see "3D"). The plate or slab you see under your finger is the one you get, however it's turned. The tray and the shelf stay where they are.
- A plate goes on both ends of a bar. The number is always the total with the bar, with no "per side" caption.
- The bars and the plates in the tray are the ones picked in Settings under Weights, "Bars and plates". Until you change them, that's 20, 15 and 10 kg barbells, 10 and 7.5 kg EZ bars, and plates from 25 to 1.25 kg, or the usual sizes in pounds.
- Seven plates fit in the tray side by side, or more on a wide screen. With more than fit, the tray slides sideways with the last one cut off, so you can see there's more. Dragging a plate up picks it up.
- Fractional plates also show their number below the plate, inside the same tap target. Dumbbells have hex heads and black bands have a lighter edge.
- The set saves only its total, so the phone remembers which bar you picked for each exercise. Plates you load on a lighter bar without picking it, like in a warm-up, come back on that bar for that weight only, until you swap the bar. Without a picked bar, or when that one is too heavy, you get the heaviest bar that makes the weight exactly with your plates. If none does, it's the heaviest that fits.
- Plates go on heaviest first. When your sizes make that fall short of the weight, or take two or more plates too many on a side, you get the fewest plates that make it.
- A split set loads each side on its own, and the 3D shows the side in the deck.
- The shelf follows the finger and comes to rest on a weight. A flick carries on for up to eight places. The number changes as a weight comes to the front.
- Nothing on the stage moves when you pick reps.
- The deck shrinks while you rest, so the list gets most of the screen (`src/workout/stage-view.ts`):
  - Closed, it's a card that floats over the list, with the look of One UI's floating bar in both navigation styles (`floatingCard`). The next set's numbers and the check are in it, and the rest clock below them. The list goes on behind it, and its last row scrolls clear of it. The flat deck closes the same way, and so does any rest, also one you start with a preset.
  - You can close and open it by hand at any time, also without a rest. The arrow is in its upper right corner, open or closed. Tapping the grabber does the same, and so does dragging. The open deck drags by the strip at its top only, because a finger on the 3D moves plates. The closed one drags anywhere. Let go halfway and it goes to the nearer end. A flick goes on by itself.
  - Tapping a set in the list opens the deck on it: the one already selected, another open one, or a done one you want to correct. Tapping a side or a drop opens it on that one. It counts as opening it by hand, and the rest clock runs on. An open deck only moves to the set, but if it was about to close by itself, as just after a tick, it stays open. The check, the set's number, the drop arrow and a scroll leave a closed deck closed. So does a tap on a closed exercise, which only shows its sets.
  - What you pick holds for that rest, also in another exercise or after you leave the workout and come back. A deck you close without a rest stays closed in every exercise, until you open it, the next rest starts or you leave the workout. With a screen reader on, it stays closed through that rest too, and opens when the rest is over.
  - The open deck slides down into the card's place (`deck-drawer.tsx`). The 3D keeps its size, because a view that changes size on every frame drops them. The check works on the way too. The open deck stays where it is when the keyboard comes up for a note, and the list gets shorter. Moving the deck there would close the keyboard.
  - Tapping a number in the card opens the pad under it. The card stays until the pad closes. With the pad open, on either deck, there is no arrow, grabber or drag, because a slip would lose the number you typed.
  - It closes 1.4 seconds after the tick, so you see the bar in its rack first. If you touch the weight, the reps slider or the pad, it waits until 4 seconds after that. When the rest is over it opens by itself, once no finger has touched the screen for 0.8 seconds. Neither happens under a finger, also one on the list, or with the pad or the keyboard open. The deck's set stays in view in the list, unless you had scrolled away from it.
  - With a screen reader on, only your tap closes it. You still make way for the weight when a rest starts.
  - With large text on a phone too short for the sets and the open deck, it's closed outside a rest too. The arrow opens it, until you close it or go to another exercise. With a screen reader on, it starts closed as well, and only your tap opens or closes it. There is no button for the muscles then. An open deck taller than the room under the header covers the lower part of the header until you close it. Where the rest strip doesn't fit under the open deck, such as at 2x on a phone 320 wide, it's hidden until the deck closes.
  - After one side of a split set, it closes only if the side you do next is resting too. The card then has one letter, the side in the deck, and a tap on it switches sides. On a phone narrower than 370 the letter and the check go under the numbers.
  - Timed sets have no 3D, so their deck stays open until you close it. In the card, the button and the check go under the time when they don't fit beside it. After the workout's last set there's no next set, so the weight stays too.
  - The words beside the rest time don't grow with the system font, or they'd cut the time off. The closed deck's smaller ones grow a third. Its icons don't grow.
  - The two decks have a rest strip each, full and small. On the way between them the strip's upper edge goes from the one height to the other, what's in the full one fades, and then what's in the small one comes up in its place. Neither is stretched, and only the deck that comes takes taps.
- For lifts with equipment, the 3D area shows the weight or you, never both:
  - "Muscles", above the check, shows you outside a rest, and then says "Weight". What you pick holds until a rest starts, or you open another exercise.
  - There is no switch for an exercise without main muscles, for your own weight, or once every set is done. Those show the weight, or you for your own weight.
- Your figure repeats the exercise with the muscles it works in the accent colour: bright for the main ones, a hint for the ones that help. Their names are beside it. It holds what's loaded: the same plates in the same colours, the EZ bar, dumbbells or kettlebells. If you open the deck during a rest and it's your own weight, you stand still with empty hands, with the side that did the work towards you. It stops moving after two minutes without a touch, and holds one pose with "Remove animations" on.
- `moveFor` in `src/stage/moves.ts`, or `ownMoveFor` for your own weight, picks the movement from the exercise's name and muscles. An exercise without its own gets the closest one. Timed sets show their timer, with no figure.
- The shelf has what a gym has. Dumbbells go up by 1 kg to 10 kg, then by 2 kg to 50 kg. In pounds it's 2.5 lb to 15 lb, then 5 lb to 120 lb. Any other weight you've logged or typed for the exercise gets its own place.
- Squats, bench presses and presses overhead rest in a rack between sets. When you tick the exercise's last set, you see its bar go back in the rack before the next exercise's equipment comes. A touch skips that. After the workout's last set, the weight you used stays in view, back in its rack if it has one, with nothing to load.
- A dumbbell or kettlebell has no number until it has a weight.
- The unit comes right after the number, at 5 as at 102.5. A short number's touch area is wider than what you see, so its box never is.
- Tapping either number opens lite's own number pad, never the system keyboard. The reps slider is under them (see below). While the pad is open you can't load plates, and a touch on the 3D closes it. On a screen shorter than 720 the pad takes the 3D's place.
- While the weight still moves, or while you type it, the big number, the set's row and the picture of the weight all show it (`live-numbers.ts`), so they always agree. An empty pad counts as 0. A number that can't be saved leaves the row and the picture on the saved weight.
- The weight saves once the plates have been still for 450 ms, before the set is ticked, and at once when you leave the app. Each write is an outbox op, so ten plates must not become ten ops. If a save fails, the bar goes back to the saved weight.
- Opening a set never changes its weight. What your plates can't make is kept until you change the load. Changing your bars or plates never changes a weight either.

### Picking reps: `RepSlider`

- Pull the thumb sideways. Every 20 dp is one rep, and pulling back takes it off again, so the number stops where your finger does. The thumb says how many you've added. On release it springs back to the middle, or jumps there with "Remove animations" on.
- A tap on the left half takes one off, and on the right half adds one. The middle does nothing.
- The thumb stops at the end of the track, and the reps still follow the finger. Within 20 dp of the edge of the screen, where the finger has no room left, they go on by themselves, faster and faster.
- A finger that first goes 6 dp up or down changes nothing, as on the rest ruler. If the system takes the finger, such as for Android's back, the saved reps return.
- The reps go from 1 to 1000. At either end there's one reject, not one per step. 0 can only come from the pad. A set with no reps and no preset starts at 8.
- The number and the set's row show the reps as you pull (`live-numbers.ts`). They save once, on release, or 450 ms after the last of a row of taps, or at once when you log the set or leave the app. Pull back to a preset and it's grey again. If a save fails, the old number comes back.
- A screen reader hears one slider, "Reps". Up and down go by one, and a double tap opens the pad.

### Without 3D: `NumberStepper`

When `useGlWorks()` is false the deck is flat, and `NumberStepper` copies Kenko.

- A drag-and-hold slider with five positions: big step down, small step down, rest, small step up, big step up. For a barbell that's -5, -2.5, •, +2.5, +5.
- A tap on a step adds it once, or takes it off. The middle does nothing. Taps save together, 450 ms after the last one, or at once when you log the set, move on or leave the app. A tick waits for a weight or reps still being saved, here and in Zen. If that save fails, the set isn't logged and the old number comes back.
- Holding repeats the step. The first repeat comes after 500 ms, and the gaps shrink to 100 ms over about 2 s of holding. On release the slider springs back to the middle.
- The first tap on a number selects it (its slider comes, for the weight or the reps). In the one row during a rest, the first tap opens the pad. The second tap opens lite's own number pad in place of the stepper, never the system keyboard. Android's back closes the pad and keeps the number. Leaving the workout saves it too, or stays with a message if the number can't be saved.
- The small step depends on equipment (Flexify): 2.5 kg for a barbell, 2 kg for dumbbells, 5 kg for machines. The big step is twice the small one.
- For a barbell, draw a flat bar with each plate on it, sized by its weight and labelled with it. It picks the bar and plates the same way as the 3D. A bar other than the usual 20 kg (45 lb) is named in the middle. There's no way to swap the bar here.
- The stepper writes to SQLite once, when the value is committed (release, the last of a row of taps, or pad confirm), not on every step. Each write is an outbox op, so ten taps must not become ten ops.
- Weights are stored as integer grams. The stepper works in the user's unit and converts on commit with `Math.round`.

### Help from a band or a machine

- Nobody types a minus. On an assisted exercise the number is a size, and a pill beside it says "help" or "added". A tap switches it, with a tick, and the app stores help below 0. At 0 it says "no help".
- The pill starts on help. It then follows the set, last time or the plan. It's in the deck, in Zen, on each side and drop, and in the routine editor. Its touch target is 48 dp.
- In a workout, the open exercise says "help" once, under its name. Its rows show help as a plain number, "35 × 10", and added weight with a plus, "+5 × 8". Everywhere else the text says "35 kg help", never "-35 kg". Screen readers hear "35 kilograms of help" in the rows, the deck and Zen.
- On a weight stack the pin picks the help, and on the band shelf the band does.
- In 3D, a pull-up with help has a band from the bar to your feet. Other moves don't draw one.
- The chart goes up as help goes down, and never pads past 0.
- Old sets may say added weight where it was help, and so may the sets your routines plan. The exercise's page offers to check them, only when you have some. The planned sets come first, under "Planned in Pull" for each routine, then the logged ones by day. Screen readers hear "Planned" on each planned set. You tick the sets, see each one before and after, and can undo it until you leave. If the exercise's sets in a routine changed in the meantime, for example on another phone, that routine stays as it is. Undo follows the same rule. Nothing starts ticked, because the weight may really have been added. Closing the offer is final on that phone, and a button at the end of the page stays.
- A custom exercise has one Bodyweight chip, with three pictures under it: just you, added, help.

### Undoing a set

- "Undo" takes back the set you logged last on this phone, from the list or either deck, in one tap and without asking. In the open deck it's above the check, where "Muscles" goes during a rest. In the closed deck it's an arrow at the left of the rest strip, away from the rest's own buttons. With no strip, as with rests off, the closed deck shows only the arrow. After the workout's last set the open deck shows it beside "All sets done".
- The set is open again with the same weight and reps, and back in the deck, also when its exercise had closed. Its rest and PR go. The rest it ended comes back with its old end, if that's still ahead and you haven't started another.
- Of a split set it takes back the side you logged last.
- It works once. Then it's gone until you log again, so a second tap can't take back the set before. It stays after the rest is over, and after a restart. Zen's "Undo last set" works the same way.
- With a logged set open in the deck, it takes back that one. So does its check, in the deck or in its row.
- For half a second after a set is saved, another tap on its row's check or on the deck's check does nothing. The second tap of a double tap would undo the set, or log the next one. Undo waits as long, because after the last set it shows up where the check was. Ticking an exercise's rows one after another still works. After Undo, nothing on the screen takes a tap for as long, because something else moves to where Undo was.
- A PR push to friends waits five minutes and checks the set again, so undoing within that time sends none.
- Screen readers hear "Undo set 2", and after it "Set 2 is open again".

## Notes on an exercise

- An exercise can keep one note, like a seat height. It shows under the exercise's name whenever that exercise is open in a workout, however it got there. Only you see it.
- The other note is for one workout, and friends see it with the workout. It sits below the lasting one, under "This workout only". The lasting note has no label.
- Neither takes any space until it has text. You write both under Note in the exercise's menu, where "Every time" or "Today only" picks which one. Closing the menu saves. Once there is one, you can also edit it on the page. Clearing the text removes it.
- The exercise's page has the lasting note under the name, so you don't need Edit for it. It starts as the same "+ Note" as everywhere.
- Every notes field here, and the one for the whole workout, has `TextField`'s fill, outline and focus border, so an open one looks like something to type in.
- An empty note is a small grey "+ Note" everywhere you can write one: the exercise's page, a finished workout, both menus of a running workout and the routine editor (`ui/add-note.tsx`). A tap opens the field. Leaving it blank, also with Android's back, puts the button back. Only the box in the exercise's menu stays until the menu closes, because it has a picker under the field.
- Copying a workout or using a routine doesn't copy the lasting note anywhere. It shows because the exercise is there.

## Timed sets

An exercise of kind `duration` logs one time per set. The kinds with a distance, or with weight and time, still use weight and reps.

- The deck shows the time big, with last time's set at that position beside it, then the check. There is no weight, stepper or barbell. Before you start, the time is the greyed hint, and the check logs it in one tap. With no hint it's "0:00", and the check says "Add a time first". When the set has no time, a tick on the watch logs last time's time for that set, or is refused with `time_missing` when there is none.
- Start counts 5, 4, 3, 2, 1 to get into position, vibrates once, then counts up from 0:00. The five seconds are never part of the time. During the countdown the button is Cancel. On Android it also vibrates if the phone locks during the countdown.
- While it runs, the time counts in the deck, in the set's row, and in the in-progress bar on other screens. A planned time shows beside it ("of 1:30"). Stop fills in the time without logging the set. The check stops and logs in one tap. During the countdown and the first second there is no time yet, so the check does nothing.
- When the time reaches the planned one, the phone vibrates once more and the stopwatch counts on. The planned time is the set's own, from a routine or typed in, never the grey hint and never a time the stopwatch filled in. Silent or Sound in the rest timer's settings turns this one off, but not the one after the countdown. On Android it also vibrates with the phone locked, unless it locked during the countdown.
- A stopwatch you forgot asks "Still going?" in a sheet, in the workout and in Zen. It asks at twice the longer of the planned time and last time's, and never before 10:00. A set with no match last time goes by its grey hint. "Keep going", Android's back and a tap outside close the sheet, and it asks again at twice the time shown then. Dragging it down does nothing. "Stop at 47:20" does what Stop does. "Use planned time, 1:30", or "Use last time, 1:12" without a plan, stops and fills in that time instead. With neither, that button isn't there. The time never stops by itself, and no answer logs the set.
- It asks only with the workout on screen. After another screen, a locked phone or a closed app, it asks when you come back to the workout. The phone vibrates once if you're in the workout when it asks, not when you come back later, and not with Silent or Sound. The next time to ask is saved with the stopwatch.
- After Stop the deck adds the difference from last time ("12 s longer"), and "Start again" replaces the time. A countdown you cancel keeps the old one. A time that was typed or came from a routine offers Start instead. A logged set has no Start until you untick it.
- Tapping the time opens the number pad in place of the button. Digits fill from the right, so 1, 1, 0 is 1:10. Done, Android's back, moving on and leaving work as they do for a weight. The longest time is 24 hours.
- There is one stopwatch. Start ends a running rest, and logging the set starts the rest as usual. Moving to another set or exercise, adding a set, logging another set, or Finish stops it and keeps the time on its set, unlogged.
- Store when the time started, never a counter. The stopwatch stays on the phone and doesn't sync. Leaving the workout, locking the phone or closing the app doesn't stop it, and the set being timed is in the deck when you come back. Discarding or finishing the workout, signing out, deleting the set, or logging it on another device ends it.
- The exercise's screen shows the all-time best time, like best weight and best estimated max. The picked range changes only the chart. An exercise logged with a weight or a distance has no best time.

## Haptics: `Haptic`

Kenko ticks on every step and does nothing else. lite grades them:

| Event | Haptic |
|---|---|
| Button that does something, icon button, opening a menu or sheet | Tap |
| Number pad key | Tap |
| One stepper step, one rep on the slider | Tick |
| Chip, segmented choice, preset, unit, set type, -15 s, +15 s, moving the deck to another set or side, how you do an exercise, swapping two rests, opening or closing an exercise or the deck | Tick |
| A routine's day on or off | Tick |
| Another lift or another routine on Home, another routine or a lift on Routines | Tick |
| Unticking a set | Tick |
| Each second of the stopwatch countdown, with the app in front. The tap on Start is the first | Tick |
| Pull to refresh, when it triggers | Tick |
| Switch | Toggle on or toggle off, a tick before Android 14 |
| Crossing a plate pair (flat barbell) | Firmer click |
| Picking up or taking off a plate | Tap |
| A plate you put on lands, one slab on the weight stack | Firmer click |
| The next dumbbell on the shelf, another bar | Tick |
| Minus or plus with nothing lighter or heavier left, the reps slider at 1 or 1000 | Reject |
| Reaching last time's weight, or the preset reps on the slider | Confirm |
| Set done, something saved or added, workout finished | Confirm |
| A refused action: "Add reps first", "Add a time first", a number the pad can't save, a form with a missing field, starting a second workout | Reject |
| Holding the start button to open its drawer | Tap |
| Stopwatch countdown ends | One 300 ms vibration, strong enough to feel on the floor |
| Stopwatch reaches the set's planned time | The same 300 ms vibration. None with Silent or Sound |
| Rest timer phase change | Android: three half-second pulses, or three of a second with Long, in front or not. iOS: one haptic in front. None with Silent or Sound |
| PR | Success |
| An achievement's plate lands, right after Finish | One firm buzz, the same as a rest phase |

- One haptic per tap. When the result plays its own, like a save's confirm, the button stays quiet (`haptic="none"`).
- Silent: rows, cards and links that only open another screen, back, scrolling, typing on the system keyboard, and anything you didn't do, such as sync or a friend's change.
- PR is the strongest, then confirm. The rest timer's and stopwatch's alerts sit outside this order, because the phone may be on the floor.
- Except for PR and the two alerts, these are Android's system effects, so the phone's own touch feedback setting turns them off. lite has no setting for it.

Screens ask for the meaning (`Haptic.tick()`, `Haptic.success()`). The kit maps each to the platform's effect. Ischys's `haptics.ts` (MIT) already maps semantic haptics to Android system effects, so the Android kit file starts from it.

## Touch feedback: `Pressable`

- `Pressable` responds as the finger lands, on the native driver, without waiting for the action. The haptic waits for the tap, so a scroll that starts on a button is silent.
- Buttons, chips, icon buttons, pad keys and cards dim to 70% and shrink to 97%, then spring back. Full-width rows and the deck's numbers only dim.
- In Settings, Zen's sheet and the Hevy import, a tap on a switch's text flips it (`SwitchRow`), and a screen reader hears one switch, with the subtitle as its hint. On the exercise leaderboard, the whole name row opens and closes the search. A row whose button does something of its own, like Allow or Remove, responds only on the button. "Add as friend" on Add friend still responds only on its switch.
- `Segmented` (`src/ui/segmented.tsx`) is a rounded track, 40 tall in a 48 touch area, with a pill on the choice. The look follows T3 Code's usage tab. The pill slides there in 220 ms, on the native driver. With "Remove animations" on it's there at once.
  - The choices share the width evenly. When a label needs more than its share, such as "Estimated max" on a narrow phone, each choice gets what its label needs.
  - Labels that don't fit in one row, as with large text, stack in the same track. They never shrink or lose words.
  - With `scrolls` they stay in one row that runs from edge to edge of the page and scrolls, for names you make up, like folders. It keeps the choice in sight, and cuts a name off at 200 wide.
- `BottomSheet` dims the whole screen the same, and Android's back, a tap outside or dragging it down closes it. All three do the same thing, on a sheet that drags.
  - A short drag springs back, or with reduced motion goes back at once. A flick closes. A small grabber at the top shows that a sheet drags, and screen readers don't get it.
  - A list in a sheet is a `SheetScroll`. A drag down closes the sheet only when the list is at its top. Until then the list scrolls, the rest of the sheet keeps still and the grabber is gone.
  - `drags={false}` is for a sheet where a slip would lose something typed, or that needs an answer. It has no grabber. "Still going?" never drags. A number pad sheet doesn't drag once you've typed on it, and Add friend doesn't while there's something in its invite field, or from the tap that makes an invite link or a sign-up code. If making it fails, it drags again.
- `Popover` (`src/ui/popover.tsx`) is a card that springs out of the button that opens it over a lightly dimmed screen. The running workout's menu and a finished workout's are two, under a button at the top right (`usePopover`). A set's, a routine's, a folder's and the routine editor's folders open beside what you tapped, wherever that is (`useBeside`).
  - It opens under the whole row its button is in, so it doesn't cut through a title or a taller button beside it. Give that row `usePopover`'s `row`. With large text the workout's sets and Finish are a second row, and the menu covers that one to stay near its button. For a button in the stack's own header use `openUnderHeader` with the header's height, as Android can report a wrong place for that button. Routines opens its header's menus beside an empty view at the top of the page (`corner`).
  - A tap outside or Android's back closes it, and screen readers find "Close" on the dim. It doesn't drag and has no Cancel. With reduced motion it doesn't grow.
  - Its rows are pills, `PillButton` and `RoundButton` (`src/ui/pill-button.tsx`), as tall as a `Segmented`: 40 to see in a 48 touch area, 8 apart and 12 from the card's edge. With large text, two that share a row stack.
- `confirmAction` asks a yes or no question in that same sheet. `Alert.alert` would look like another app, and in a browser it does nothing.
- The title says what will happen, as a question. Add one short line only for a consequence the title doesn't say. Then come Cancel and a button that names the action, in red if it deletes or removes something.
- Only the action button means yes. Cancel, back, a tap outside, dragging the sheet down, leaving the screen and being signed out all mean no. A question too tall for the screen scrolls, and drags from its top.
- An open sheet steps aside while a question is up, then comes back. State it must keep lives outside it.
- The check pops when you tick a set. A set another device logged fills in without it.
- With the system's reduced motion setting on, nothing shrinks or pops. It only dims. Exercises and the workout's deck open and close at once.

## 3D

- Anything 3D goes in a `StageBox` (`src/stage/stage-box.tsx`). It draws with `expo-gl`, and only the screen in front has a GL view, so there is never more than one.
- `expo-gl` is patched (`patches/`) so closing a GL view can't freeze the app on phones that use ANGLE. Android builds it from source for that. Drop both once Expo fixes `deinitEGL`.
- Labels and controls are ordinary views on top. A screen reader never lands on the 3D, so everything a gesture does also has a button that says what it does, or an action on the label where turning is concerned.
- People are in `src/stage`. `engine.ts` poses and draws them, `moves.ts` has the exercises, and `body/` has the mesh and skeleton behind one `index.ts`. `pnpm figure` rebuilds the mesh with Blender. A person's look comes only from their `Person` value (`people.ts`).
- The loader and the people share [Blender equipment](../apps/mobile/scripts/iron/README.md). Simple shapes stand in while the file loads or if it fails. Swapping meshes does not move the weights.
- When 3D fails, `useGlWorks()` turns false until the app restarts, and the screen shows its flat controls. Nothing may need 3D to work.
- With "Remove animations" on, things appear in place. Following your finger still works, because you're the one moving it. A turn has no glide then, and a double tap goes back at once.
- Every model turns by hand, all the way around and up and down (`src/stage/turn.ts`). It stays where you leave it, with a short glide after a flick. A finger that lands stops the glide, so a tap gets the plate it lands on. It never goes to a front, back or side view by itself.
  - Down stops where you look up at it from a little below the floor, which fades out. Up stops just short of straight above.
  - All of a turned model stays in view, through the whole rep. The eye goes back as far as that takes, or the equipment gets smaller.
  - A new exercise starts at its best angle. Yours stays through reps, sets, rests and another weight, and until then nothing else turns the model. Another exercise or a double tap eases it back. On a turned bar or stack that works on the plates and slabs too, and the weight stays what it was before the two taps. One tap does nothing to the angle.
  - On a page that scrolls, a drag has to start sideways to turn the model, and then up and down tilts it too. In the workout's deck any direction turns it.
  - A screen reader gets "Turn left", "Turn right", "Look from higher", "Look from lower" and "Back to the start angle" as actions, and hears which side is in view.
- It draws only while something moves. A still screen costs nothing.
- Don't animate the box's size. Android can't resize a GL view's drawing, so each new size makes a new GL view.
- `/dev/stage` shows all the equipment, to check it on a phone.

## Rest timer

The timer starts by itself when a set is done, and shows both in the workout list and on the lock screen.

- A rest is running or over. There is one alert, at the end. The strip's bar fills with the accent while you rest. Once over, the whole strip has that colour and says "Rest over", and the in-progress bar on the other screens turns with it. LiftLog has a "ready" phase in between, for its minimum and maximum rest. lite has one rest time, so it doesn't.
- While you rest the time counts down to the end. Settings can make it count up instead: the time since the set was logged, from 0:00. Once the rest is over both show the time since it ended, as "+0:12". Nothing counts down a second time. The strip, Zen, the in-progress bar, a split set's small time, the lock screen and the spoken labels all show the same time. Android's own notification clock can't show the "+", so there "Rest over" is the only sign.
- While counting up, -15 s, +15 s and a time picked mid-rest move the end of the rest, not the time shown. The setting stays on the phone and doesn't sync. A running rest follows a change at once.
- A rest that's over counts until you tap Done or log the next set, for 30 minutes at most. Then you walked off, and it goes from the app and the lock screen.
- Store `endsAt`, and `startedAt` for counting up, never a running counter. The phone computes the watch's `restEndsAt` from when the last set was logged and the exercise's effective rest (routine, remembered pick, or default, respecting "Start after each set"), and the watch schedules its own buzz. The watch doesn't hear about -15 s, +15 s, Skip or the notification's buttons; changing a rest setting mid-workout recalculates the watch's `restEndsAt` from the last logged set.
- Adding a drop ends the rest its set started, and the rest starts once the set and all its drops are done. Unticking the set or any drop ends that rest, and so does turning the set below into a drop while anything in the two is open. A split set with one side still to do keeps that rest, because the other side comes before the drop.
- Each side of a split set has its own rest, from when you logged that side (`splitRests` in `src/workout/saved-rest.ts`). The strip shows the side you do next large, with −15, +15 and Skip for it, or Done once its rest is over. The other one is small. Tapping the small one swaps them, and the deck turns to that side. Turning the deck to a side swaps them too.
  - On a set that isn't split you wait for one rest, so two of them show as the one that ends last, with no letter and nothing to swap. That goes for the strip, Zen, the in-progress bar and the notification, and only that one buzzes. Skip ends both. When −15 takes its end before the hidden one's, the hidden one ends with it. Turn to a split set, of any exercise, and both show again if they're still running (`showSides` in `src/workout/saved-rest.ts`).
  - After your first side only that one rests, small and alone, because the other side is free to go.
  - Each side has its own notification, and each alerts once, when its own rest is over.
  - Logging a side replaces only that side's rest. An even set or another exercise ends both.
- No rest timer before a drop set or after a warm-up (Hevy, Flexify).
- Unticking the set that started the rest ends it. Unticking an earlier set leaves it running. If it's the set you logged last, the rest before it [comes back](#undoing-a-set).
- A set rests for the exercise's rest in the routine, or else the one remembered for the exercise, or else the default. The default is 1:30. Settings changes it with the same number and ruler as the exercise's menu, from 0:15, or typed, up to an hour.
- The exercise's menu has its rest as one big number. Minus and plus change it by 15 seconds, and the ruler under it goes from Off to 5 minutes. Tap the number to type any time up to an hour. A drag on the ruler saves once, when you let go. The phone remembers it for the next workouts. Where the routine sets a rest, the pick changes this workout only. "Back to default" drops both.
- The Rest page in Settings lists the remembered rests under "Rest by exercise", once there is one. A tap on one opens its rest on the same dial. "Back to default" removes it from the list and closes the sheet. Signing out, or in to another account, forgets them all.
- The remembered rests and the default stay on this phone, so other phones don't sync them. The watch gets them in the workout state the phone builds, and updates when you change a pick or the default during a workout.
- "Start after each set" off means no rests and no rest strip. Turning it off ends the running rest, and the watch gets no rest while it is off.
- Presets of 1, 2 and 3 minutes, one tap away. Boostcamp users complained when it removed them. While resting, tapping the time opens the dial instead, at what's left rounded up to 15 seconds. Each time you pick runs from now, and the least is 0:15. The dial stands still while the rest runs on behind it. It closes when the rest is over, or when it becomes the other side's.
- -15 s, +15 s and Skip sit on the rest strip (Ischys). Once the rest is over only Done is left. People change rest often mid-workout, up and down, so the buttons stay. They change only the rest that is running, never the exercise's rest: the next set rests for the usual time again. The strip shows one time and no total. There are two sizes of it, with the same time and the same buttons:
  - **In the open deck** the time is large and the buttons are words. Beside the time they are narrow, so it fits at full size on a phone 360 wide, up to "59:59". Two cases still shrink a little there: 10 minutes or more with an "L" or "R" in front in light mode, by up to 4%, and long times with a large system font. Two rests have the buttons under them.
  - **In the closed deck** the strip is small, so the card covers less of the list. The time is 28, well under the set's 44, and minus, plus and skip are icons, with a check for Done. A screen reader hears "15 seconds less", "15 seconds more" and "Skip rest" in both. The buttons look 36 high but are 48 to tap, and they alone set the strip's height. The progress line divides the set and the strip.
- Android: a promoted ongoing notification, from LiftLog's `workout-worker` module. iOS: a Live Activity.
- The rest runs on without the app. On Android an exact alarm moves the notification to "Rest over" and alerts: a buzz, and a banner over other apps. That works with the app in the background, the screen locked or the app swiped from recents. In front it buzzes the same, without the banner.
- Settings has Silent, Vibrate (at first), Sound (the phone's notification sound) and Both. The Rest page has Buzz, where Short is three half-second pulses and Long is three one-second ones, and "Alert me". Until I stop it repeats the alert until you open the notification shade, come back to the app, press a button, or log a set. With a sound or Until I stop it, the notification also alerts with the app in front, and there it goes on until you do one of the others.
- lite buzzes the phone itself, as Flex (MIT) does, and doesn't leave it to the notification (`Buzz.kt`). A notification's vibration is off on silent, in Do Not Disturb and in battery saver, and a touch haptic is too weak to notice in a pocket. Skip, Done, -15 s, +15 s, "+1 min" and the next set cut the buzz off at once. With Until I stop it the notification vibrates, because Android ends that one when the shade opens. Where the phone mutes the notification, lite buzzes once instead.
- Android fixes a channel's sound and vibration when the app makes it, so each mix that a channel plays has its own "Rest timer" category. The app makes one when it's first needed, and it takes over what someone silenced or blocked before. Another sound can be picked in Android's own settings for the category.
- "Keep screen on" (off) holds the screen while resting and for as long again after it, on any screen of the app.
- Android 12 and 12L let people turn exact alarms off, and then alerts can be late. Only then, Settings shows "Alerts can be late" with Allow.
- The buzz counts as an alarm, so it also plays on silent, in Do Not Disturb, in battery saver and without notification permission. Silent in lite's own settings turns it off. Android still blocks it when Do Not Disturb blocks alarms (total silence does), or when the phone's settings turn vibration off for alarms or altogether. lite doesn't work around that.
- The sound and the banner follow the phone's silent mode and Do Not Disturb, except the one lite turns on itself (see "Zen"), and the "Rest timer" notification category.
- The notification names the exercise and set ("Bench press, set 2") and has "+1 min" and Skip, which says Done once the rest is over. A tap opens the workout. "+1 min" after the end starts a minute from now. The buttons work with the app closed: the phone's native side keeps the rest, moves the alarm and hands the change to the app when it next runs.
- No progress bar on the notification. Without a foreground service nothing could move it between alarms. The system's own timer does run.
- Without notification permission there's no sound, no banner and nothing on the lock screen. The buzz and the timer in the app work the same.
- The running rest stays on the phone and doesn't sync. Reopening the app brings it back with the right time, unless its workout is no longer open or the rest was over more than 30 minutes ago. The notification goes away then too. Signing out ends it.
- Force-stopping the app in Android's settings, or restarting the phone, cancels the alarm. Opening the app sets it again.

## The PR moment

Hevy plays a sound and shows a banner. Flexify shows a snackbar. In lite a PR is the best moment of the session.

- A PR card names the record ("New estimated max PR", then the exercise and "100 kg × 5, Estimated max 116.5 kg") with one chart line for that exercise, and plays the success haptic.
- The card opens right under the header, over the top of the list, so it never covers Finish.
- It has no close button. It follows your finger up, left or right. A flick or a long enough drag takes it away, and anything shorter springs back. Pulling it down does nothing. With reduced motion it goes at once.
- It goes by itself after 6 seconds. While your finger is on it that waits, and the 6 seconds start over when you let go.
- A phone's screen reader reads the card as one thing, and a double tap dismisses it.
- The card fires only when the user completes a set on this device and `core` flags it. It never fires when `prKinds` changes from a pull, a recompute after first sync, or an import.
- The set's own row shows the PR mark (see "The set row"). The same set shows a PR badge on the friends screen, where friends can react with one tap. The watch buzzes for it.

## Private workouts

- Settings has "Who sees new workouts" on its Friends page: Friends (the default) or Only me. A new workout has it from the moment it starts, whether it's empty, from a routine or copied. Changing it leaves running and past workouts alone.
- Tapping Finish doesn't ask who can see the workout. The sheet says "Only you can see this" when it's private.
- Holding Finish opens the same sheet with "Who can see it": Friends, or Only me. That's for this workout only. It starts on what the workout is now, and the choice saves with Finish. "Keep going" drops it. Screen readers offer it as an action on Finish.
- The running workout's menu has "Friends see it" and "Only me" side by side, and so does a finished workout's. A tap saves it and the menu stays open. It doesn't ask, because either can be undone.
- Hiding takes the workout away from friends who already saw it, once their phones sync. So the app says who can see it now, and never that nobody saw it.
- While a private workout runs, the header has a lock after the sets, which a screen reader calls "private". A finished one says "Only you can see this" with what that means and a Share button. In History and Home's Earlier it has a lock.
- [sync/social.md](sync/social.md#private-workouts) has the rules.

## A workout left running

- A workout finished more than three hours after its last logged set ends at that set. The finish sheet says so first: "It ends on 5 Dec at 11:05, when you logged your last set."
- It ends when you tap Finish if a set's time can't be right, such as one later than now.
- Workouts finished before this rule get the same end once, after the phone's next full sync (`repairFinishTimes` in `core`). Imported ones keep theirs.

## A finished workout

- It's you and one page at a time, as on Home (`src/history/lift-pages.tsx`). The first page is the whole workout: its volume, its sets and time, and you standing with the muscles you trained lit up. Then each exercise has a page, where you do its best set with that weight. Swipe, tap the next one's name, or tap a tick. The ticks of exercises with a new best are in the accent colour. Under the ticks are the muscles' names, also without 3D. Then you're not there, and the pages stay.
- Under the first page every exercise is one line with its weight. One with a new best says what it beat, like "Heaviest yet, was 82.5 kg". A tap on the line turns to that exercise. Then come how it compares with last time, what you reached, your notes and the comments. Posting a comment turns back to this page.
- Under an exercise's page are its records, the one that says the most first, then the others in its superset, its note and its sets. A tap on its name opens its progress. A gain too small to see after rounding isn't shown.
- "2,156 kg more than last time" opens that workout. The volume leads, and the date, reps and sets that changed come under it. With the same volume the reps lead, or else the sets, and with no change at all it says "Same as last time". It compares with the last workout from the same routine, or with the same title when there is no routine. Without one, or with the default title "Workout", it isn't there.
- A done set's number is on accent, with an arrow when it set a record (`src/workout/set-cell.tsx`). A friend's workout has the same ones.
- You edit the title in place, here and while the workout runs. A title too long for its line ends in "…" until you tap it, and again when you leave it.
- Its menu is a popover with Save as routine, who can see the workout, and a bin that deletes it after asking. Without a logged set there's nothing to save, so Save as routine isn't there. Right after Finish the screen has no header, so the menu's button is beside the title.
- A split set shows both sides in its row, "L 15 kg × 10  R 15 kg × 8", left first whichever you logged first. A side that doesn't fit goes on its own line, and RPE and reactions go under it. A screen reader reads each side as one item. A friend's workout uses the same `src/workout/set-value.tsx`.

## Progress

- An exercise's page shows you doing it under the chart, with a light weight, the muscles it works lit up and their names on the left. When its name doesn't say how it goes, or no move here is close to it, you stand (`shownMoveFor` in `src/stage/moves.ts`). About half the library stands. Without 3D the names stay as two lines.
- One chart per exercise with a range toggle (3M, 6M, 1Y, All, as in Ischys), and under it which number to draw, such as Estimated max, Weight or Volume. Both are the kit's `Segmented`. Nothing more.
- The page has no how-to steps, and the app doesn't ship their text. Your own note is at the top, or a small "+ Note" without one. A library exercise ends with you and the muscles, and your own exercise with Archive. Edit is at the top.

## Achievements

`core` has the rules ([achievements.md](achievements.md)). An achievement is a weight plate with its number on it. Accent plates are reached, and a grey one fills up around the rim.

- Finishing a workout that reaches something shows a screen in the accent colour first. The plate drops in and lands with one buzz, anything else it reached sits below, and "See the workout" or Back goes on to the summary. With several, the big plate is the one furthest up its own steps.
- That screen shows once. Opening the workout again, an import, a sync or the app being killed never brings it back. The plates stay on the workout, under "Reached today" right after Finish and "Reached here" later.
- Finishing never depends on it. The workout is saved first, and the summary waits at most 0.6 seconds for the answer. If the read is slower, the summary shows and the plates join it when they arrive. If it fails, the summary is as it was.
- With "Remove animations" on, the plate is in place from the start, still with the buzz.
- The achievement on Home opens the collection: the closest one, the ones you reached, then the rest. "Welcome back" is only there once you have it, because nobody should aim for a month off.
- One achievement's page lists its steps with the day you reached each. A reached step opens its workout.
- A friend's page opens theirs, without the three social ones.
- A lift's goal is in the unit of your plates and a total's goal is in tonnes, whatever the app is set to. In lb, a total's page adds the pounds.
- Until the first sync is done there are no plates, only a line that says your history is still syncing.

## Recaps

`core` has the rules ([achievements.md](achievements.md)).

- The month's name at the top of Home opens your month: four numbers against the same days of the month before, the days you trained, and your best lifts. It shows once you have a finished workout.
- The arrows in the header change the month, and Back still leaves in one step. The earlier one stops at your first month.
- Under your month are the year, and the group's month once you have a friend. Friends has a button for the group's month too, beside Leaderboards. The year has a tile per month that opens it.
- The group's month has a bar per person in the friends' order, not ranked, and who did the most of each thing. Your bar is accent and your friends' are the grey Compare uses (`muted`). Private workouts don't count there, your own included. They do count in your own recap.
- Until the first sync is done there are no numbers, only a line that says your history is still syncing.

## Onboarding

People remember Kenko's first screen, and it's a single animated splash, not a flow.

- Text types out line by line, and the "Get started" button uses a low-stiffness, bouncy spring.
- Show onboarding once, on first launch. Kenko shows it on every launch, which is a mistake.
- Ask for notification permission here, not in the middle of a set. Flexify asks mid-set. It covers the rest timer and friend alerts. Anyone who said no can turn it on in Settings.
- Then the account: an invite, a username and a password. Keep everything else to at most two questions: display name, and kg or lb.
- "Invite link or code" takes a sign-up link, the whole message it came in, or a plain code. A link or message fills in the server too, and the field becomes a "Joining lite.example.com" row with Change. "Server URL" shows only for a plain code, and always when signing in.
- Nothing goes to the server before "Create account", so people see which server they're joining first. A server on plain HTTP keeps `http://` in its name.
- Opening a sign-up link fills in the same row. If something is already entered, the app asks before replacing the invite, and the username and password stay. Someone who already has an account is told so, and nothing changes.
- After you sign out, or when the server ends your sign-in, the app opens on "Sign in" with the last server and username filled in. You only type the password. "Create an account" starts empty, and a sign-up link still opens there with its own server.

## Home

`src/home/` draws it, and `readHome` reads all of it at once, so nothing on it jumps.

- The week is the first line: a tick on a day you trained, a dot where a routine is planned, and a filled circle for today. A trained day opens its workout. Its heading is the streak from two weeks on, otherwise the day's name, with the month beside it.
- Streaks count weeks, not days, so a rest day never breaks one (Strava, Ladder).
- Under it is what you train today: the routine's name as large as it goes, and its lifts on a 3D bar. One lift shows at a time, with its weight, its sets and what comes next.
- A sideways swipe changes the lift, and only the plates that differ come and go. The row of lines under it does the same with a tap. Because of that swipe the bar on Home doesn't turn, unlike every other 3D model (`lift-box.tsx` has no `TurnArea`).
- A tap on the lift opens its progress. While a workout runs it opens that workout.
- A lift that needs no equipment shows you doing it. A lift without a weight has its sets in the big spot. Without 3D a bar is drawn flat, and other equipment is only in the words.
- What it opens on, in this order: the workout that runs, on the lift you're on; what's planned today and not done; what you did today; and otherwise the routine that comes next, with its day. When no routine has a day, that's the one on top of the start button's drawer, so both name the same one.
- With several for today, their names stand side by side and a tap shows that one's lifts. A routine you finished twice today has its name there once, with the latest workout. Start opens the drawer with all of them on top.
- There is one Start. With One UI it's beside the floating bar, with Material it's pinned under the list, and while a workout runs the in-progress bar takes its place.
- "This week" lists what you did since Monday and what's planned from today on. A done row opens the workout and a planned one opens the routine. The count says "2 of 3 complete" when routines have days, otherwise "2 complete". When routines have days, one you did twice in a day has two rows but counts once. A planned day you missed isn't in the list or the count.
- Each row has a small picture of you doing its first lift, with the muscles it works lit up. Each picture is drawn once, off screen, after Home shows (`src/stage/stills.ts`), so the list has no live 3D. Without 3D it's an icon.
- Then comes the achievement you're closest to. It's read after Home has drawn, because it goes through your whole history, and its room is held until then. It opens the collection.
- Last come the last two workouts from before this week. With nothing to train there's a way to make a routine, look at the exercises and invite a friend, and to import from Hevy before your first finished workout. Routines and Friends are tabs, so Home has no button for them.

## Routines

The page shows one routine at a time (`src/routines/routine-stage.tsx`). What it shows and says is in `src/routines/page.ts`.

- It opens on what's planned today and not done, and otherwise on the routine that comes next, the same one Home shows. Once you pick another, it stays there.
- The name is as large as fits in the words' column (`nameSize`), so a long one never covers you. The phone's text size only raises the smallest it gets, and one long word can still take it lower. Only a word too long for even 16 points breaks. Under it is when it's planned: "Today, then Thu", "Next on Mon", "Done today, next on Thu". A routine with no days says when you last did it.
- You stand beside it with the muscles it works lit up. A tap on a lift shows you doing it, with its weight, and a second tap goes back. Lit muscles change at once with no fade when you switch routines or tap a lift, while the body's turn and pose stay smooth. The figure stays where it is and the words scroll over it when they don't fit. Before you scroll, the page then ends between two lines of the lifts, never halfway one (`cutLine`). Without 3D or with a screen reader, a lift opens its progress.
- A sideways swipe goes to the next routine in the folder, turns you a little as your finger moves, and lights the neighbour's muscles once the drag passes the threshold or flicks fast enough. The lines at the bottom do the same with a tap (`Ticks`, the ones on Home). So you don't turn on this page, as with the bar on Home.
- Folders are a `Segmented` that scrolls. Routines in no folder are under Other, last. With one tab there's no row. Each folder opens on its first routine.
- A tap on the name edits the routine. The dots beside Start have the rest of its menu. The dots in the header are the folder's, and + makes a routine in this folder, or a new folder.
- A new routine, one you saved, a copy and a new folder show at once. Moving a routine takes the page to its new folder. When one is deleted, its neighbour shows. Deleting a folder leaves its routines under Other.
- "Today" is the phone's own date and time zone, here and on Home. It moves on at midnight and when the app comes back to the front. A screen reader hears a routine's days, "today" and "Done today", or when you last did it if it has no days, and its note.

## Friends screen

ARCHITECTURE.md describes the screen. From the research:

- Whoever is training now comes first, large and moving, repeating the lift of their latest set with their weight and the muscles it works. Ten minutes after that set they stand still. With more than one, a swipe or a tick goes to the next, and whoever you're looking at stays when another one starts. It opens their workout, and the six emoji under it react to the whole workout. It's the page's only live 3D, and it stops once it's scrolled away (`src/friends/live-stage.tsx`).
- Then come the last two weeks' finished workouts, newest first, at most 20, each as a poster with a still picture of that friend doing their best set (`src/friends/poster.tsx`). The best set is the best record, or else the best other set, by estimated max. Warm-ups don't count. A record gets a taller poster, a bigger number and "New best".
- A tap on a poster reacts with 🔥, and another tap takes your reaction back. Holding it opens the six emoji by your finger. The name opens the workout. A screen reader gets the name first, which says the whole workout, then the reaction, with the other emoji as actions.
- The pictures are drawn one at a time, off screen, and kept until the app closes, and none is drawn while you scroll or after its poster is gone. Until one is there the poster has its words, and its size doesn't change.
- Three pills above it all lead on. Everyone is a sheet with who trained on which day this week, and a row in it opens that friend's profile. The others are the leaderboards and the month you all had.
- With friends but no workouts in two weeks it says "Quiet two weeks".
- A friend's workout says "Today", "Yesterday" or "3 days ago" for up to 6 days, then its date.
- A profile and a live workout start with that friend alone, with a few words on the left. Drag sideways to turn them.
- With no friends yet you stand there with a hand up, across from an outline of whoever comes. The Add friend sheet starts the same way (`src/friends/pair-stage.tsx`). An invite link shows who sent it, once the server has said who. When either is accepted, they stand there and you high five.
- Add friend asks who it's for: "Already on lite" makes a link, "New to lite" a sign-up invite, a link with the server and a one-time code in it. From the Friends page in Settings it opens on "New to lite". A sign-up invite has an "Add as friend" switch, on at first. Off, the new person gets an account and neither of you sees the other's workouts. Each side of the switch keeps its own code, so the text always describes the code you see. On a server too old for the choice, off gives an error and no code, and the button goes, because each try uses up one of the week's invites. "Have an invite?" is under both. Its Accept invite button is plain and disabled until you type something, then accent. A sign-up invite pasted there, or a friend invite pasted in onboarding, gets a message saying where it belongs.
- Private workouts never show, and warm-ups don't count as recent work. Without 3D, Friends has the same words with no figures, a profile has their initial, and a live workout starts at its numbers. Accepting an invite link then goes straight to Friends, which says who you added.
- Someone training shows how long they've been at it ("Now, 20 min"), the current exercise and the count of completed sets, or "Just started" (see [visibility](sync/push-pull.md#visibility)).
- lite says a friend is training now only while it knows: the live socket is open and a sync has worked since it opened (`src/sync/live-data.ts`). A lost connection has 15 seconds to come back, so a short reconnect changes nothing. After that the dot, the ring at their feet and the elapsed time go, and "Now, 20 min" becomes "Last seen training". The words stay and still open the sets that got here. Their profile says the same, and their workout says it in place of the elapsed time. With no sets logged, "Just started" becomes "No sets yet". They come back with the first sync. A connection that dies silently takes up to 50 seconds longer to notice, unless a sync fails first.
- On Leaderboards, the last board stays until the one you picked is read, and an exercise's title changes with its numbers. If that read fails, the old numbers go and "Try again" takes their place, with no alert.
- In a friend's workout the summary, the notes, the reactions, the buttons and each exercise or superset are 24 apart. What's inside one is 8 to 16 apart.
- A superset in a friend's workout is one block: a "Superset" tag with the number of exercises, no lines between them, and a line after the last.
- In Compare, "ahead" is written next to the name of whoever leads an exercise. A long name is cut short before it.
- A friend's profile lists their best lifts by estimated max. Exercises of kind `duration` get their own "Best times" list under it, longest first, since a weight and a time can't be ranked together. Warm-ups and private workouts never count.

## Reactions

- React opens six emoji in place: 👏 🔥 💪 ❤️ 😂 🤯. Picking one closes them. Your own emoji again takes it back, and another one replaces it. [sync/social.md](sync/social.md#reactions) has the rules.
- A friend's workout has a chip per emoji with its count under the numbers, then React. Once you've reacted, your chip is filled and React goes away. Any chip opens the emoji, with everyone's names under them.
- A set has one chip: the emoji used and how many people reacted, or a smiley. It shows on sets with a record and on sets someone already reacted to.
- On your own workout each emoji has the names beside it. You can't react there.
- Someone who isn't your friend is a name only, with no link.
- History counts reactions to the workout and its sets together, and comments beside them.

## Comments

- Comments sit under a workout's sets, yours or a friend's, oldest first. The comment box stays at the bottom. A comment you post scrolls into view above the keyboard. [sync/social.md](sync/social.md#comments) has the rules.
- They work offline. Yours shows at once and says "Sending" until the server has it.
- Tapping a comment offers Copy text, and Delete comment if you wrote it or it's on your workout. There is no confirm after that and no undo.
- A private workout keeps the comments it had and has no comment box.
- The box counts characters from 450. Over 500 you can't send. After 50 comments of yours on one workout the box goes away.
- Right after Finish there is no comment box, only Done.
- A comment the server refused says "Not posted", with Copy text and Dismiss. It's on the workout and at the top of Friends, since the workout itself may be gone. The text stays on this phone, also after closing the app, until you dismiss it or another account signs in.

## Notifications

- The bell on Home opens the list. A number on it says how many are new, up to 9+. Only what others do for you counts: a reaction or comment on your workout, an answer on a workout you commented on, and someone accepting your invite.
- The list also has friends' PRs, your own PRs and last month's recap. The button in the header can leave those three out. That choice stays on this phone. Under it are the switches for which alerts buzz you.
- It goes back 30 days, newest first. Everything on one workout is one row, with up to two faces. Names that don't fit become "Christopher and 2 others". Tapping a row opens what it's about.
- Opening the list marks it read, on your other phones too. What was new stays under New until you go back, also after you open a row. Once it has synced, it takes the Android alerts about you away, and new ones stay quiet while it's in front. Alerts about a friend's own workout stay.
- Swiping a row either way clears it, on all your phones. A screen reader has a Clear action instead. Undo is there until you clear another row or leave. If something new happens on a cleared workout, its row comes back with that.

## Zen

The workout with everything else off the screen: one set at a time, read from the floor and tapped with a thumb. It's another view of the same workout. The workout screen still picks the set, saves it, starts the rest and finishes, so an edit, the watch and the rest notification show in both.

- **Getting in and out.** The Zen button in the workout's header opens it in one tap. The first time, a sheet asks for "Quiet other apps" (on, Android only), "Keep screen on" (on) and "Every workout" (off), then "Start Zen". The X and Android's back go to the normal screen.
  - Someone who saw the sheet before it had "Quiet other apps" gets it once more on Android 11 and later, with their choices as they were. A workout that opens in Zen shows it on top of Zen. There, closing it counts as seen too, and changes no setting.
- **Every workout.** Workouts open in Zen. Turning Zen on or off in a workout wins for that workout, also after a restart. Zen can't add exercises, so a workout that opens without any stays on the normal screen until you tap the Zen button.
- **Quiet other apps.** Android 11 and later. While Zen shows, also in the background, lite turns on its own Do Not Disturb mode, "Lite Zen". Notifications from other apps make no sound and no banner, and wait in the shade. Calls, alarms, media and lite's own rest alert get through. lite never changes the phone's own Do Not Disturb. If that's on too, it decides about the rest alert's sound and banner, as without Zen. The buzz plays either way.
  - Android asks for permission once, in its own settings. "Start Zen" on the sheet opens Zen and then that list. After a refusal only the Zen page in Settings offers "Allow", and Zen works without the quiet.
  - It ends when Zen closes: Finish, discard, the X or back, signing out, or a workout that ended on another device, once this phone hears about it.
  - It also ends an hour after lite was last in front, and starts again when you come back to Zen. That covers a forgotten workout, or one finished on the watch.
  - If Android ends lite, or lite crashes, an alarm ends it within 5 minutes, or about 9 while the phone sleeps. A restart of the phone ends it after the first unlock.
  - Force-stopping lite in Android's settings leaves it on, because Android then cancels the alarm. Opening lite ends it, or turning the mode off in the phone's quick settings.
- **The screen is the rest strip.** When the accent covers the screen, it's your turn. Done clears it, and the accent rises from the bottom while you rest, up to the top when the rest is over. A timed set with a planned time drains to empty at that time, and the clock counts on. The text is drawn in the colours of both sides and cut at the edge. The status bar's icons turn black or white, whichever reads better on what's behind them, the accent or the background.
- **Your turn.** The exercise and its lasting note, a mark for each set, "Rest over +0:12" after a rest, the weight and reps, and Done. Tap the weight or the reps for minus and plus, in the deck's steps. A step saves when you let go, or at once when you leave the app.
- **Rest.** The time, the next set, and "Add 2.5 kg each side" when it's on the same barbell with other plates. The next exercise's name shows from the start of the rest. A tap anywhere shows -15 s, +15 s, Skip and "Undo last set" for five seconds. With rests off, Done goes to the next set. Done waits half a second before it takes a tap for a new set, because it shows up under a thumb that was on Skip. With "Alert me" on Until I stop it, a "Stop ringing" button shows once the rest is over, until you tap it or log the set.
- **Timed sets.** Start, the five second countdown, the time "of 1:00", and Done.
- **All sets done.** How many sets, how many new records, and Finish, which opens the usual finish sheet. A set and its drops count as one.
- **What waits.** The PR banner shows when you leave Zen, and achievements after Finish.
- **Split sets.** "Left side" or "Right side" shows under the marks, and Done logs that side. The time is the rest of the side you do next. The other side's rest shows once it's that side's turn. "Undo last set" takes back the last side.
- **What Zen can't log.** A distance, or a weight with a time. It names the exercise and has a button to the normal screen, with that set open.
- **Remove animations.** The accent moves in tenths.
- **Screen readers.** They read one copy of the text, and the time isn't read out each second. The rest buttons stay until you tap again.
- Numbers don't grow with Android's font size, because they fill the width already. Other text grows, and the middle shrinks to fit a short screen.

## Settings

What people change most works right on the screen. Everything else is a row that says what's set and opens a page of its own, so you can read your settings without opening them. From the top:

- **Account.** Your name and "Synced", or what's wrong with [the connection](#the-connection). Its icon stays on your picture while it lasts.
- **Rest.** The switch, the default as one big number (see "Rest timer"), and what happens at the end: Silent, Vibrate, Sound or Both (Android only). A line under them says what the Rest page has set. Off leaves only the switch.
- **Look.** System, Light or Dark. "Themes and bottom bar" shows the themes you have now and opens a page with every theme and the navigation bar. Light and dark each have their own theme: a card's name sets both, and each of its circles sets one. Material You takes the wallpaper's colours and shows only on Android 12 and up. A new wallpaper shows the next time the app starts. On this phone only, and signing out keeps it.
- **Friends, Zen, Weights** and **Import from Hevy.** The import's row says how many workouts it skipped because you deleted them, when there are any.

The pages:

- **Account.** You come first: your figure with the muscles you trained lately, your name as big as it fits beside it, your username, since when, and how many workouts. Tap the name to change it in place, with Save and Cancel under it. Without 3D the words stand alone. Under that, one card has this phone, the others signed in, each with Remove, then one line for sync: "Synced", "N pending changes", "Connecting" or "Waiting for first sync", with "Sync now". While it runs the line says "Syncing", for 10 s at most once it's clear that the server doesn't answer. When sync stops or the server refused changes, sync gets a card of its own over the phones. It has the reason's icon and words from [the connection](#the-connection), red only when it needs you, or "Everything else is synced" over the refused changes. An app that's too old has "Get the update" there in place of "Sync now". It stays there while a retry runs, so nothing jumps. A retry you asked for says "Syncing" in the reason's room, and any other keeps the reason and says "Retrying now". When it moves, a screen reader follows it if your tap moved it, and hears about it otherwise. The refused changes have the server's message and Dismiss, then Clear all. Five show, and "Show more" has the others. The error code shows only when the message is blank. Dismissing removes the message only; the row keeps its `sync_error` flag. "See the changes" opens this page. This phone is there even while the others load or when they can't, with a line that says which. Sign out is alone at the end, with the server under it. It asks first, and says that workouts stay on the phone or how many changes haven't synced. If the server can't be reached, it asks again before signing out on this phone only.
- **Rest.** Buzz (Short or Long, while it vibrates), Alert me (Once or Until I stop it, unless it's silent), Clock (Counts down or Counts up), Keep screen on, and Rest by exercise once an exercise has its own. On this phone only.
- **Friends.** "Who sees new workouts": Friends or Only me (see "Private workouts"). It syncs to your other devices, and friends can't see it. "Tell me when a friend" has a switch per alert, and they apply to all your phones. If Android blocks lite's notifications, a "Turn on" button comes first. A server without push says so instead. Until the server answers, the rows are there without a switch position, and you can't switch them yet. See [push-notifications.md](push-notifications.md). "Invite someone new" opens Add friend on "New to lite".
- **Zen.** "Open every workout in Zen", "Quiet other apps" (Android only) and "Keep screen on", for all of Zen and apart from the rest's (see "Zen"). While Android doesn't allow the quiet, a note says which app to pick, with "Allow" beside it. On this phone only.
- **Weights.** kg or lb, which syncs and shows everywhere at once. "Bars and plates" opens a screen with your barbells, EZ bars and plates, in your unit. Each unit has its own lists. Tap a size to turn it on or off, or add one from 0.1 to 100. The last one of a kind stays on. There's no count of how many you have. On this phone only. Signing out keeps the lists and forgets the bar picked for each exercise.

The Hevy import is its own screen: pick the CSV, check the counts (with a switch for workouts from after you started lite, see [import.md](sync/import.md)), say whether the weight on assisted exercises was help when there is any, watch it run, read the summary. It waits for the first sync, and you can't leave while it writes.

## Not building

- A feed, comment threads, public profiles, share graphics, "suggested athletes" (Hevy).
- Video, units on every number, long onboarding (JEFIT has 20 onboarding screens).
- Plate and warm-up calculator screens. You see the plates while you load them.
- RPE input for now. It can come back later, asked during rest when your hands are free (Ischys).

## Code we can reuse

lite is MIT licensed, so copyleft (GPL/AGPL) code cannot be copied in — take ideas only, not code:

- **LiftLog (AGPL-3.0)** is incompatible with MIT, so we take ideas, not code. It runs Expo 58 with `@expo/ui` and `.android.tsx` twins, the same layout as ours. The useful reference parts are the rest timer notification module and the "training now" and week strip pieces.
- **Ischys (MIT)** for `haptics.ts` (keep the upstream MIT notice if copying). It's an Expo app with a Wear OS bridge too.
- **Kenko (GPL-3.0)** is incompatible (and written in Kotlin Compose), so we take ideas, not code. It's maintained on Codeberg (`codeberg.org/iamlooker/kenko`). The GitHub repo is a mirror.

Copied files keep their upstream license header and get a line in the README's credits.

## Not designed yet

- Body weight entry (decision 10 in the sync spec).
- The finish sheet's disconnected-watch warning from [live-and-watch.md](sync/live-and-watch.md#finishing-a-workout-on-the-phone). The sheet and its count of sets it will drop are built; the warning waits for the watch app.

## Open questions

1. Step sizes in pounds. The kg values come from Flexify. Pounds probably want 5 lb for a barbell, but nobody has checked.
2. Hevy's minimized workout bar, and how you type numbers into it, came from the research agent's memory, not a source. Check on a real phone before copying it.
