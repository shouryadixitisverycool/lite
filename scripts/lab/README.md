# UI lab

Try a new version of a screen next to the one in the app, on your phone, and leave notes on it. Every version is a real React Native component in the real app, with made-up data. None of it ends up in a release.

```sh
pnpm lab up
```

This installs what's missing, starts the lab as a service and prints its link. The service starts again after a crash or a reboot. Run it once per checkout. Edits show up on an open phone in about a second.

You need Node, pnpm, `systemd` and a machine on a tailnet with HTTPS certificates turned on. The lab has no password, so it uses `tailscale serve`, which only your tailnet can reach. Never put it behind Funnel.

## Add an experiment

Make a folder in `apps/mobile/lab/experiments`. Its name is the experiment's name in links and notes, so pick one no other branch uses.

```
experiments/home/
  index.ts    what it is
  a.tsx       version A
  b.tsx       version B
```

`index.ts` holds plain data. Don't import anything but the type, because Node reads this file too.

```ts
import type { Experiment } from "../../experiment";

export default {
  title: "Home",
  route: "index", // the file in src/app that the versions replace
  about: { A: "Today first", B: "The week first" },
} satisfies Experiment;
```

A version is a file named with one letter, with a component as its default export. That's all it takes to add one. It can use anything from the app through `@/`, such as the kit, the theme, the icons, `usePathname` or `readSelfHome`. "Current" is always there and is the app's own screen.

`apps/mobile/lab/experiments/sample` is a tiny working example. `experiment.ts` describes the other fields:

- `path` is the page to open, for a route with parameters.
- `switches` adds your own, such as `{ tone: ["plain", "warm"] }`. The first value is the default. Read it with `useSwitch("tone")`.

Two rules:

- `src/` must never import from `lab/`. Metro stops with an error if it does.
- Change a screen in `src/` only when the experiment is over and a version won. Then move that version into `src/` and delete the experiment's folder.

## The switches

They are in the link, so a link shows someone else exactly what you see.

| Name | Values |
| --- | --- |
| `v` | `current`, `A`, `B` and so on |
| `data` | `one`, `two`, `rest`, `done`, `running`, `new`, `lots` |
| `scheme` | `light`, `dark` |
| `theme` | `lite`, `grove`, `ocean`, `ember`, `iris` |
| `text` | `1`, `1.3`, `2` |
| `nav` | `material`, `one-ui` |
| `w` | `fit`, `320`, `360`, `412` |
| `now` | the local time on the phone, `2026-12-30T17:40` if you leave it out |

The data comes from `apps/mobile/lab/seed.ts`. It goes into the app's own database, so screens read it the way they read real data.

## Other branches

Each checkout runs its own lab with its own link. Every lab lists the experiments of the others, so one bookmark is enough. `pnpm lab links` prints them all. `pnpm lab down` stops this checkout's lab and keeps its notes. Run it before you delete a worktree.

To restart a lab, run `pnpm lab up` again.

## What it can't show

The lab runs in a browser. Vibration, how a drag feels and 3D speed are different in the app. Judge those on a real build.
