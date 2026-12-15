## Summary

<!-- What changed and why. Name the files or behaviour a reviewer should look at first. -->

## Testing

<!-- What you ran and what passed. For the server, `go vet ./...` and `go test ./...` in `server/`.
     For the app, the typecheck and tests, and which phone, watch or emulator you ran it on.
     Say what you didn't run or couldn't check, and why. Example: no iOS build because you don't have a Mac. -->

## Sync and data

<!-- Delete this section unless the change touches `packages/protocol` or adds a database migration.
     Protocol change: did you bump `protocolVersion` (and `minProtocolVersion` if old builds can't sync), and does an older app build still sync?
     Migration: does it apply cleanly to a server that already has workouts in it? -->

## Screenshots

<!-- Required when the change alters how something looks. Delete this section otherwise.
     Keep only the rows the change touches. If it changes colours, add a dark-mode row under each one, like "iOS phone, dark".
     Use a test account and made-up workouts, not your friends' names or real training history. The repo is public.
     The ./*.png paths below only load if gh uploads the files. Keep this body in a file next to the
     images and run `gh pr create --body-file body.md --attach ./before-ios.png --attach ./after-ios.png`
     (or `gh pr edit`), with one --attach for every image in the table. If the PR body still shows ./before-ios.png after that, the upload failed.
     Opening the PR from the web UI leaves these paths broken. Drag the images into the table instead. -->

| | Before | After |
|---|---|---|
| iOS phone | ![Before, iOS phone](./before-ios.png) | ![After, iOS phone](./after-ios.png) |
| Android phone | ![Before, Android phone](./before-android.png) | ![After, Android phone](./after-android.png) |
| Wear OS watch | ![Before, Wear OS watch](./before-wear.png) | ![After, Wear OS watch](./after-wear.png) |
