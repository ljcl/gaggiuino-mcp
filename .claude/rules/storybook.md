---
paths:
  - "**/*.stories.tsx"
  - "**/*.mdx"
  - "apps/storybook/**"
  - "apps/storybook/.storybook/**"
  - "packages/ui/src/__fixtures__/**"
  - "vitest.stories.config.ts"
  - "scripts/{story-shots,playwright-chromium}*.ts"
  - ".github/workflows/storybook.yml"
not-loaded-for:
  vitest.config.ts: "Named as the name the root config must not take. The files with that name are package configs, which this rule does not bind."
  knip.config.ts: "Its entry guards a dependency in apps/storybook/package.json, which this rule loads for. Knip fails if the entry goes alone."
---

# Storybook

Stories live next to their components in `packages/`, so this file loads for
a story in any package, beside the `AGENTS.md` file of that package.

`apps/storybook` renders co-located stories: story files live next to their component in
`packages/shot-graph/src` and `packages/ui/src`, plus standalone docs-style stories in
`packages/design-system/stories`. `main.ts` registers `@storybook/addon-mcp`,
`@storybook/addon-vitest`, `@storybook/addon-a11y`, and `@storybook/addon-docs`.

## Sidebar order and story titles

`preview.tsx` sets `options.storySort.order` to
`["Introduction", "Design System", "UI", "Shot Graph"]`. The review page comes first, then one
root per package from the bottom layer up, in the order `turbo boundaries` enforces. The list
names roots only, so a new story in an existing package needs no edit. A root that the list does
not name sorts after the named ones. Storybook reads `storySort` from the source text of
`preview.tsx` when it builds the index, so the value must stay an inline literal. A `const` in its
place stops the build.

The title convention:

- **A component story takes its title from its file.** Its glob's `titlePrefix` in `main.ts`
  gives the root, so `packages/ui/src/Legend.stories.tsx` is `UI/Legend`. Do not set `title`
  in these files without a reason.
- **`titlePrefix` applies to an explicit title too.** `ChartAccessibility.stories.tsx` sets
  `title: "Chart accessibility"` and lands at `Shot Graph/Chart accessibility`. A title that
  repeats the prefix lands at `Shot Graph/Shot Graph/...`.
- **A curated docs story sets its full title**, for example `Design System/Token Reference`.
  The `packages/design-system/stories` glob has no `titlePrefix` because `Introduction.mdx` lives
  in it, and a prefix would move the review page to `Design System/Introduction`.
- **A title rename is a breaking change.** Storybook makes a story's id from its title and its
  export name. The id is the story's URL on Pages, its `bun run shots` argument, and part of its
  `test:stories` test name. Rename a title or a story export only on purpose, and say so in the PR.

`Introduction.mdx` is the review page for a person who reviews UI work on Pages: what each
toolbar control simulates, the viewport presets, which stories are CI gates and what each one
enforces, and what only a person can check. Add a new gate story to its list.

`apps/storybook/sidebar.test.ts` checks the order and the page. It builds the index with the
`StoryIndexGenerator` that `storybook build` uses, and asserts that `introduction--docs` comes
first and that the roots are the four above. A new root fails it on purpose: add the root to
`storySort.order` and to the test together. It also asserts that every `?path=` link on the review
page names an entry that exists. CI does not build Storybook, so without the test a broken sort or
link shows first on Pages. It is `apps/storybook`'s turbo `test` task, and it runs in Node, not in
a browser. Like the packages' plain vitest runs, it has no `test:coverage` script.

## Story smoke tests

Every story also runs as a Vitest browser-mode smoke test: `bun run test:stories` locally, cached
as the `//#test:stories` turbo root task (inputs: story/package sources, the Storybook config,
the `tsconfig.json` chain that Vite's transform reads for `jsx`, and
`scripts/playwright-chromium.ts`, which the root config imports).
`.github/workflows/ci.yml`'s `stories` job runs this on every PR and main push. The root
`vitest.stories.config.ts` (deliberately not `vitest.config.ts` — vitest searches parent
directories for a config, so a default-named root config would hijack `apps/server`'s bare
`vitest run`) defines a single `storybook` project via `@storybook/addon-vitest`'s `storybookTest`
plugin and renders each story in headless Chromium (Playwright). The project's `test.dir` must
stay at the repo root: the addon pins the project root to `apps/storybook` (configDir's parent)
but resolves the co-located story globs against `test.dir`, and with the two misaligned no story
files are found. Needs Playwright browsers (`bunx playwright install chromium --with-deps`).
Browser resolution: `launchOptions.executablePath` comes from
`resolveChromiumExecutablePath()` (`scripts/playwright-chromium.ts`), which returns `undefined` —
a no-op — whenever Playwright's own pinned build is installed (the normal case, local or CI). It
only resolves a path in sandboxes that ship a *different* pre-installed Chromium and block the
download (`PLAYWRIGHT_BROWSERS_PATH`/`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` pass through turbo for
this).

**A story's viewport applies only through `.storybook/vitest.setup.ts`.** The addon tries to
set it and fails silently: it imports `@vitest/browser/context`, which Vitest 5 no longer serves.
So every story rendered at Vitest's 414×896 frame, and the `claudeIosCard` stories tested a
414 px card. The setup file gives `preview.tsx`'s `beforeEach` a way to resize the frame to the
viewport a story selects (one of the `"<n>px"` options in `preview.tsx`), and back to 414×896
for every other story. A story that depends on its viewport asserts `window.innerWidth` in its
play function, so it fails if the viewport stops applying. Remove the workaround once the addon
imports `vitest/browser`.

`bun run test:stories:coverage` runs the same smoke tests plus v8 render-path coverage of every
`packages/*` source the stories execute in the browser, writing `coverage-stories/coverage-summary.json`
(cached as `//#test:stories:coverage`, gitignored). The `storybookTest` addon pins the project root
to `apps/storybook`, so `coverage.allowExternal: true` in `vitest.stories.config.ts` is
load-bearing — without it every `packages/*` file is "external" and the report is empty. Plain
`bun run test:stories` stays coverage-free for fast local runs.

Each story also runs a per-story accessibility check via `addon-a11y`'s Vitest integration (axe-core),
visible in Storybook's Accessibility panel and in each test's reporting output. `preview.tsx` sets
**`a11y: { test: "error" }`**, so a violation *fails* `bun run test:stories` rather than being
recorded and passed over — the addon's own default is `"todo"`, which does the latter. The gate
covers **every** story in the repo, design-system docs stories included.

Practically, this means a new story cannot ship an unlabelled control, and it also means the
Storybook canvas is part of the contract: the preview decorator paints `document.body` with
`--color-background-primary` unconditionally. Scoping that to "only when a host theme is active"
leaves the dark stories drawing dark-mode text on Storybook's white canvas, which axe correctly
reports as 1.05:1 contrast. A host always supplies a background; the canvas has to
model that or every dark story reports contrast failures that do not exist in production.

Two rules the gate enforces are worth not re-breaking:

- **De-emphasis is a colour step, never stacked opacity.** `opacity: 0.6` over
  `--color-text-secondary` composites to 3.4:1 and over `--color-text-tertiary` to 2.3:1, and a
  faded legend state lands as low as 1.7:1. Comparison headers and
  legend states step down to `--color-text-tertiary` at full strength (4.8:1 light, 4.7:1
  dark) instead.
- **The chart wrapper is `role="group"`, not `role="img"`.** Recharts renders the legend's toggle
  buttons *inside* `ResponsiveContainer`, and `img` makes its whole subtree presentational — which
  hides those buttons from assistive tech and trips axe's `nested-interactive` rule. The chart is
  interactive (`accessibilityLayer` gives the plot keyboard traversal), so `group` is also the
  honest description.

**The gate does not cover MDX pages.** `@storybook/addon-vitest` excludes `*.mdx` from the run, and
addon-a11y leaves `#storybook-docs` out of its axe context. So `Introduction.mdx` and the autodocs
pages get no axe check in CI. The review page uses plain Markdown in Storybook's light docs theme.
The preview decorator does not run on an MDX page, so the Backgrounds and Host Theme toolbars do not
change it. When it was written, axe-core 4.12 found no violations on a static build at 360 and
1280 px. Check it again by hand if the page gains its own components or styles.

There is intentionally **no pixel-level visual-regression gate**.

## Story screenshots

`bun run shots --list` prints every story id; `bun run shots <id>...` renders one or more to PNGs
under the gitignored `story-shots/` directory (`scripts/story-shots.ts`). It builds (or reuses) a
static Storybook and drives headless Chromium via Playwright, sharing the same
`resolveChromiumExecutablePath()` fallback as the story smoke tests. Useful flags: `--width`/`--height`,
`--dark`, `--hover <selector>` (with `--hover-at x,y`), `--globals`, and `--url` to shoot a running
`bun run storybook` dev server instead of the static build.

These are **look-at-it artifacts for visual review, never committed baselines** — there is
deliberately no pixel-level visual-regression gate (see above), so nothing diffs these PNGs against
a prior run. They exist so a human or an agent without a reachable browser tab can see what a story
actually renders.

## Autodocs

`@storybook/addon-docs` generates a **Docs** page for every component from its stories, JSDoc, and
react-docgen prop table, enabled with the `autodocs` tag applied project-wide.

Placement is load-bearing: the tag must be a literal named export in the project's own
`apps/storybook/.storybook/preview.tsx` (`export const tags = ["autodocs"]`) — Storybook merges
named preview exports with the default `definePreview(...)` export, but the docs indexer only
picks up project tags declared there, not tags nested inside the `definePreview` call itself. The
addon is registered in both `main.ts` (manager UI) and the `definePreview` `addons` array (docs
rendering), mirroring how `addon-a11y` is wired.

## Agent access

- Storybook ships a Model Context Protocol server (via `@storybook/addon-mcp`)
  with story, docs, and test tools. The endpoint is pre-wired in `.mcp.json`:
  `storybook` at `http://localhost:6006/mcp` (while `bun run storybook` runs).
- The `main` Storybook is hosted on GitHub Pages at
  https://ljcl.github.io/gaggiuino-mcp/ (`storybook.yml`) for browsing; it is a
  static build with no MCP endpoint.

`storybook.yml` deploys on every push to `main` that touches `packages/**`,
`apps/storybook/**`, `bun.lock`, root `package.json` or `turbo.json`, the composite
setup action, or the workflow itself. It is live and green, so a failed Pages deploy
is a real regression to chase, not an expected state. It also carries a
`workflow_dispatch` trigger, so a transient Pages failure can be retried without
pushing a dummy commit.

`apps/storybook` depends on `@gaggiuino/ui` even though nothing in that workspace
imports it: Storybook finds ui's stories by directory glob in `main.ts`, and the
dependency is what puts ui in turbo's `build:storybook` task graph. Without it a
ui-only merge cache-hit and redeployed the previous `storybook-static` — the change
never reached Pages. `knip.config.ts` carries a matching `ignoreDependencies` entry,
and `apps/storybook/turbo.json` uses the repo's `dependsOn: ["topo", ...]` JIT pattern.

## Stories run the whole app against a fake host

`ShotGraphApp.stories.tsx` renders `ShotGraphApp` with `createFakeApp` from
`@gaggiuino/ui/fake-app` (`packages/ui/src/__fixtures__/fakeApp.ts`). So the
four host hooks and the app's composition run in story play functions. They used
to be at 0% of functions in story coverage, and the compare-ordering regression
(#258) shipped through that gap. Four things are load-bearing:

- **The seam is `useHostRoot`'s `useConnect` option.** It defaults to ext-apps'
  `useApp`, so production calls the same hook as before. There is no other way
  in: `useApp` always connects through `window.parent`.
- **The fake keeps a timeline, not only a call list.** `events` holds each
  request the app sent (`phase: "call"`) and each answer the host gave
  (`"resolve"` or `"reject"`), in order. "Was the context update answered before
  the message went out?" is then two indexes into one list. Each request method
  also has an `fn()` spy under `spies`.
- **A server tool with no handler stays pending.** `nextToolCall(name)` hands
  the play function the next call to answer with `jsonResult` or `errorResult`.
  That is how a story holds the slow state, or answers a stale call after the
  current one. `errorResult(text, { retryable: false })` is a failure the
  server marks final.
- **It fakes the `App` methods the shell calls, not the protocol.** A check on
  the wire format (`ui/message`, `ui/update-model-context`) still needs a real
  host.

`ShotGraphApp`'s `slowAfterMs` and `contextDebounceMs` props exist for these
stories. The slow story shortens the first so it does not wait four seconds.
The context stories lengthen the second so that two clicks always land inside
one window, even on a loaded CI runner.

The fake also records the options the app passed to `useConnect`
(`connectOptions`), so `DeclaresDisplayModes` checks the `capabilities` that
`ui/initialize` sends. Each fake has an `id`, and the stories key the app on it.
Storybook runs the loaders again when a story re-renders, and an app cannot
change its `useConnect`, so a new fake must mount a new app.

An app reads only part of what a hook returns, so its stories cannot pin a
hook's own contract. `packages/ui/src/host/HostHooks.stories.tsx` renders a
hook alone against the fake and reads its return value: `toolInputEnd` is
`null` whenever `toolInput` is set, and `flush` drops the pending debounced
update.
