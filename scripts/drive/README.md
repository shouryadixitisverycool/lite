# lite Driver (`scripts/drive`)

Deterministic Playwright runner for visually verifying `lite` screens, catching runtime/console/network regressions, generating labeled contact sheets, and capturing repeatable MP4/GIF clips of real UI + 3D WebGL interactions.

## Prerequisites

1. Build the static browser demo (reuses Metro cache on repeat builds):
   ```sh
   pnpm --filter @lite/mobile demo
   ```
2. Ensure Playwright is installed in `tests/demo`:
   ```sh
   (cd tests/demo && pnpm install --ignore-workspace)
   ```

## Usage

Run against the built demo (`apps/mobile/dist/demo`):

```sh
node scripts/drive/run.mjs \
  --script scripts/drive/scripts/visual-matrix.json \
  --out /tmp/lite-drive-matrix
```

Run against a live `expo start --web` dev server instead:

```sh
node scripts/drive/run.mjs \
  --url http://localhost:8081 \
  --script scripts/drive/scripts/visual-matrix.json \
  --out /tmp/lite-drive-dev
```

## Outputs & Exit Status

- Prints `REPORT <kind> <detail>` for any `console.error`, `pageerror`, outside network request, or failed assertion.
- Ends with `SUMMARY shots=<n> clips=<m> reports=<k> CLEAN` (exit 0) or `PROBLEMS` (exit 1).
- Writes `<out>/run.json`, `<out>/shots/*.png`, `<out>/clips/*.mp4` (+ optional `.gif`), and `<out>/contact-sheet.png` when 2+ shots are captured.

## Deterministic Preview Query Params

The driver automatically injects `?now=<iso-or-ms>&seed=<string>` so:
- `preview-bootstrap.web.ts` seeds reproducible timestamps, streaks, and activity ages.
- `stage/engine.ts` initializes every 3D figure's rep/idle clock from a hash of `seed:id` instead of `Math.random()`.

## Supported Step Ops

- `goto` (`path`), `waitReady`, `wait` (`ms`), `waitText` (`text`, `exact`, `timeoutMs`), `waitStill` (`intervalMs`, `timeoutMs`)
- `setTheme` (`theme`: `lite|grove|ocean|ember|iris`, `scheme`: `light|dark`, `reload`)
- `tapText` (`text`, `exact`, `index`, `waitMs`), `tapLabel` (`label`, `role`, `index`, `waitMs`), `tapPoint` (`x`, `y`), `tapCanvas` (`rx`, `ry`, `index`), `dragCanvas` (`from`, `to`, `steps`, `index`), `scroll` (`dx`, `dy`)
- `assertText` (`text`, `exact`, `absent`), `assertNoOverflow`
- `shot` (`name`, `selector`, `clip`, `fullPage`)
- `captureClip` (`name`, `fps`, `durationMs`, `gif`, `gifWidth`, `actions`, `tailMs`)

## Contact Sheet Helper

Generate a labeled grid from any folder of images or sample frames from any video:

```sh
python3 scripts/drive/contact_sheet.py --video cut.mp4 --fps 2 --cols 5 --out sheet.png
```
