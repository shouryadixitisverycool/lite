# lite Spatial Review Board (`scripts/review-board`)

A lightweight infinite-canvas review board where humans and agents collaborate on video cuts, UI mocks, and driver captures. Inspired by spatial review whiteboards (`tldraw office`).

Every card shows its lineage arrow (`parentId`), one-line diff note, review status (`new`, `approved`, `needs-work`, `rejected`), and pinned spatial/timestamp marks saved directly to `.review-board/board.json` (gitignored).

## Quickstart

Add cuts or import a `scripts/drive` run:

```sh
node scripts/review-board/cli.mjs init --title "lite Launch Video"
node scripts/review-board/cli.mjs import-drive --run /tmp/lite-drive/run.json --group ui-matrix
node scripts/review-board/cli.mjs add --file cut01.mp4 --title "Cut 01" --group launch-video --note "First rough cut"
node scripts/review-board/cli.mjs add --file cut02.mp4 --title "Cut 02" --group launch-video --parent c001 --note "Shifted track +2.8s so drop hits 3D bar reveal"
```

Open the interactive board:

```sh
node scripts/review-board/server.mjs --port 4173
```

Read open human feedback from an agent:

```sh
node scripts/review-board/cli.mjs marks --unresolved
```
