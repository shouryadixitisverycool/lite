## Summary

<!-- What changed and why. Name the files or behavior a reviewer should look at first. -->

## Testing

<!-- What you ran and what passed. For the server, `go vet ./...` and `go test ./...` in `server/`.
     For the app, the typecheck and tests, and which phone, watch or emulator you ran it on.
     Say what you didn't run or couldn't check, and why.
     Example: no iOS build because you don't have a Mac.
     Use made-up data in any output you paste here, not real Hevy exports or friends' workouts. -->

## Protocol and migrations

<!-- Delete this section unless the change touches the sync protocol (`packages/protocol`, or
     `protocolVersion` / `minProtocolVersion` on the server) or adds a database migration.
     Protocol change: did you bump `protocolVersion`? If older app builds can no longer sync,
     did you also bump `minProtocolVersion`?
     Migration: does it apply cleanly to a server that already has workouts in it? -->

## Screenshots

<!-- Required when the change alters how something looks. Delete this section otherwise.
     For motion or interaction changes (3D plate loading, stepper, rest timer, 3D stage transitions),
     include a short trimmed GIF (8-15 s) alongside static screenshots — `scripts/drive/run.mjs`
     can capture repeatable PNGs, contact sheets, and GIFs from the web demo.
     Keep only the rows the change touches. If you can't build a platform, drop its row and say why
     in Testing. If the change affects colors, add a dark-mode row under each phone row, like
     "iOS phone, dark" with ./before-ios-dark.png and ./after-ios-dark.png.
     Use a test account and made-up workouts, not your friends' names or real training history.
     The repo is public.
     The ./*.png paths below only load if gh uploads the files. Keep this body in a file next to the
     images and run `gh pr create --body-file body.md --attach ./before-ios.png --attach ./after-ios.png`
     (or `gh pr edit --body-file body.md --attach ...`), with one --attach for every image in the table.
     If any ./*.png path from the table still shows in the PR body after that, that upload failed.
     Opening the PR from the web UI leaves these paths broken. Drag the images into the table instead. -->

| | Before | After |
|---|---|---|
| iOS phone | ![Before, iOS phone](./before-ios.png) | ![After, iOS phone](./after-ios.png) |
| Android phone | ![Before, Android phone](./before-android.png) | ![After, Android phone](./after-android.png) |
| Wear OS watch | ![Before, Wear OS watch](./before-wear.png) | ![After, Wear OS watch](./after-wear.png) |
