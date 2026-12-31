# How lite looks

Read this whole page before you change a screen. [UI.md](UI.md) says how each screen behaves.

`pnpm lint` checks the rules marked **checked**. Nothing checks the rest, so look at the screen and at a screenshot of it.

## What stands out

1. Decide what matters most on the screen and make it the biggest thing on it. Everything else is smaller or quieter. In Settings the rest time is one big number, and on Home it's today's lift. If every row weighs the same, it's just a list of buttons and toggles.
2. One accent button at a time. It's the one that moves you on, and the others are `secondary` or `plain`. The main exception is Routines, where every routine planned for today has an accent Start.
3. `accent` means training: work done, progress, and that button. `ink`, the theme's `text` and `primary`, means a choice or a control. In a comparison you're accent and a friend is `muted`. Accent text and thin icons are too faint to read, except the two on `onAccent` that UI.md names. Errors are red.
4. Colour is never the only sign. A word, a shape or a number says it too.

## What to leave out

5. Don't say what the screen already says. Leave out a button for a page that's in the tab bar, a line that repeats the title above it, and a row of zeros before the first workout.
6. No decoration without meaning. A mark that's on every row says nothing, and a check that can't be tapped looks like a button.
7. No gradients, and no stripe down one side of a block. Set a block apart with space, a heading, a line under it or a surface fill. **Checked.**

## Words and numbers

8. Join short facts with commas: "4 exercises, 12 sets". No dots, bullets or dashes. A menu path uses "then", and a lone "–" is an empty value. **Checked**, except a hyphen.
9. Labels are plain and short, like "Rest by exercise". A heading has no full stop.
10. A button says what it does: "Import 12 workouts", "Try again", "Revoke". In a `confirmAction` question the way out is "Cancel".
11. When something fails, say what failed. Add one line only if it's true and useful: what's still safe, or what to do next. Never show the raw error. `notifyFailure` logs it. If core or the server gives a known reason, show that. **Checked for errors the code catches.**
12. Times are "09:05" and lengths are "1:30". Dates are "18 Dec", with the year when it isn't this one. Counts and volumes have commas from 1,000 (`groupDigits`) and weights don't. Never use `toLocaleString`, because Hermes' Intl support varies by build.
13. It's "Estimated max", never "e1RM" or "1RM", to the nearest 0.5 kg or 1 lb (`roundOneRm`). Round only the text, never what lite stores or compares.

## Sizes, colours and space

14. Text uses a role from `ui/type.ts`: `<Text role="title">`, or that role's size. A new size is only for an emoji, a label in a picture or a big number fitted to its box, and needs a reason beside it. **Checked.**
15. Colours come from the theme, through `useColors` or `themedStyles`. Only 3D equipment and people have colours of their own, and only inside the 3D. **Checked.**
16. Corners are 8 on buttons, fields and most cards, 4 on small parts, 16 on a sheet, and 24 on a popover and the large cards in Settings. A pill or a circle is round to its full height. **Checked.**
17. Content starts and ends 16 from the screen's edge, and so do titles and text buttons.
18. Space shows what belongs together. A control sits closer to what it changes than to anything else. Groups are 24 apart, and cards in a list 10 or 12.
19. Nothing moves when data arrives. Hold its place while it loads.

## Parts to use

The kit is in `apps/mobile/src/ui`. Don't draw your own version of these:

20. `Pressable` for everything you tap, with at least 48 to touch. `hitSlop` counts. A row that looks like one target responds anywhere on it, so a switch with a label is a `SwitchRow` (`settings/components.tsx`).
21. `Segmented` for one choice out of a few, `BottomSheet` for a sheet, and `Popover` for a small menu under a button at the top right.
22. `confirmAction` for every yes or no question. `Alert.alert` is only for a message with one OK button.
23. `MessagePage` for a page where something is missing, and `FailedRead` for one that couldn't load. It has a heading, at most one line, and one button.

## When the check fails

It says what to use instead. If something is right as it is, put the reason on the line right above the value:

```ts
pickerText: {
  // look-ok text-size: an emoji, fitted to its 48 button
  fontSize: 26,
},
```

The rules' names are `text-size`, `corner-radius`, `raw-colour`, `separator`, `gradient`, `side-stripe` and `raw-error`. In JSX, write it as `{/* look-ok separator: the product's own name */}`. A look-ok that nothing needs fails too.

`scripts/look/exceptions.json` lists what broke a rule before there was a check. Never add to it: CI fails if it grows. When you fix one, run `pnpm look --update` to take it out. When you move one to another file, move its line too.

The check only reads `apps/mobile/src`. It can't see a value that's calculated, comes from another file or a constant inside a function, or is a prop, like `size={15}`. It misses an error's text in `const { message } = e`. It also doesn't read the Android and watch code. All of that still has to follow this page.
