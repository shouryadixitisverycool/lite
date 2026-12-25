# Browser demo test

Opens the built browser demo in Chromium. It goes through the app's screens and fails if one asks for something outside the demo's own site, reaches sign-in, or crashes. It sits outside the pnpm workspace, so normal pull request checks don't install a browser.

From the repo root:

```sh
pnpm --filter @lite/mobile demo
cd tests/demo
pnpm install --frozen-lockfile --ignore-workspace
pnpm exec playwright install --only-shell chromium
pnpm test
```

`apps/mobile/src/demo/demo.test.ts` checks the same rule on the server calls themselves, and runs with the other unit tests.
