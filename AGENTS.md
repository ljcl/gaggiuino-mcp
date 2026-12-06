# Gaggiuino MCP Server

Remote MCP server for integrating a Gaggiuino espresso machine with AI tools.

## Where the other records are

This file holds what applies to the whole repo. The records for one package
are in the `AGENTS.md` file of that package. The records for a topic whose
files share folders with other files are in `.claude/rules/`. Before you
change a file, read the file that this table names for it.

| Before you change | Read |
| --- | --- |
| a file in `apps/server/` | [`apps/server/AGENTS.md`](apps/server/AGENTS.md), and the topic files that it names |
| a file in `docs/upstream/` | [`.claude/rules/server/upstream.md`](.claude/rules/server/upstream.md) |
| `scripts/fake-machine.ts` or `scripts/fake-machine.test.ts` | [`.claude/rules/server/fake-machine.md`](.claude/rules/server/fake-machine.md) |
| `scripts/test-auth.sh` | [`.claude/rules/server/http.md`](.claude/rules/server/http.md) |
| a file in `packages/shot-graph/` | [`packages/shot-graph/AGENTS.md`](packages/shot-graph/AGENTS.md) |
| a file in `packages/ui/` | [`packages/ui/AGENTS.md`](packages/ui/AGENTS.md), and the two sections of [`packages/shot-graph/AGENTS.md`](packages/shot-graph/AGENTS.md) that it names |
| a file in `packages/design-system/` | [`packages/design-system/AGENTS.md`](packages/design-system/AGENTS.md) |
| a file in `apps/storybook/`, or a story (`**/*.stories.tsx`) or an MDX page (`**/*.mdx`) in any package | [`.claude/rules/storybook.md`](.claude/rules/storybook.md) |
| `vitest.stories.config.ts`, `scripts/story-shots*.ts`, `scripts/playwright-chromium.ts` or `.github/workflows/storybook.yml` | [`.claude/rules/storybook.md`](.claude/rules/storybook.md) |

Claude Code loads these files by itself, but only on demand:

- The `AGENTS.md` file of a package loads through the `CLAUDE.md` link beside
  it, as this file does. It loads when Claude reads, writes or edits a file in
  that folder with a file tool. A Bash command that reads one file, such as
  `cat` or `head`, counts as a read. An edit made only through Bash, such as
  `sed -i` or a script, does not count. So read a file before you edit it that
  way.
- A file in `.claude/rules/` loads in the same way, for a file that matches
  its `paths` list.
- A file that loads on demand gives only its first 40,000 characters on a 200K
  context window. `bun run size` keeps each one under that limit, and this
  file under its own budget. It also fails when a note does not load where it
  should. "Bundle size budget" lists the checks.

Other agents load none of these files, so follow the table. A quoted section
name with no file named is in the same file or in this one.
`bun scripts/agent-notes.ts --for <file>` lists the notes that Claude Code
loads for one file.

## Architecture

- **Runtime**: Bun (TypeScript)
- **Transport**: Streamable HTTP on port 8000 (`/mcp` endpoint), the stateless 2026-07-28 revision only — a 2025-era `initialize` gets HTTP 400 and `-32022`
- **Deployment**: Docker container (any Docker host), exposed via HTTPS tunnel or reverse proxy
- **Monorepo**: Bun workspaces with Turborepo (`apps/*` + `packages/*`)

## Key Directories

- `apps/server/` - MCP server (tools, prompts, resources, client)
- `apps/storybook/` - Standalone Storybook app, serves stories from all packages
- `packages/shot-graph/` - React + Recharts MCP App for interactive shot graphs
- `packages/ui/` - Shared MCP app shell: host plumbing (`src/host/`) plus presentational components (AppShell, ErrorState, ToolbarButton, Legend, Skeleton, Tooltip), an `ErrorBoundary` and the `useFocusHandoff` hook
- `packages/design-system/` - Shared design tokens, components, and host theme presets
- `packages/vite-config/` - Shared Vite config helpers for MCP Apps
- `packages/tsconfig/` - Shared TypeScript configurations
- `apps/server/src/data/profiles.yaml` - YAML profile documentation (not machine profiles)
- `apps/server/src/data/prompts.yaml` - System prompt for espresso dial-in guidance
- `apps/server/src/data/*.example-local.yaml` - Templates for user-specific overrides (copy to `*.local.yaml`)
- `docs/plans/` - Design docs and implementation plans
- `docs/upstream/` - Verbatim vendored copies of the Gaggiuino project's own API
  reference (`rest-api.md`, `websocket.md`, `MQTT.md`), plus the errata that
  corrects them

## Agent Skills

Project-scoped Agent Skills are vendored under `.agents/skills/` and surfaced to Claude Code
via symlinks in `.claude/skills/`. Externally-sourced skills are tracked in `skills-lock.json`
(source + content hash); locally-authored skills are not locked.

- `mcp-authoring` — locally-authored, framework-neutral guidance for building and reviewing MCP
  servers and apps (primitives, tool schema design, MCP App UI, testing). Use it when changing
  server tools, resources, or the shot-graph MCP App. To exercise this server, use
  `apps/server/src/mcpTestClient.ts` in a test or the curl recipe in "Testing the MCP
  endpoint" below: a v1 SDK client speaks only the revisions that open with `initialize`
  (newest 2025-11-25) and gets `-32022`.
- `backlog-sweep` — locally-authored procedure for re-verifying open GitHub issues against the
  current code and fixing drift. Run it after an epic, breaking change, or wide refactor merges.
- `bun` — Bun runtime, package manager, test runner, and bundler usage (well-known source).
- `github-actions-docs` — docs-grounded help for authoring GitHub Actions workflows (GitHub
  source). `.github/workflows/ci.yml` runs CI on every PR and main push, and the release and
  publish workflows (`release-please.yml`, `docker.yml`, `publish-mcp.yml`, `storybook.yml`)
  are all live — see CI and Releases below.

## MCP Tools

| Tool                    | Purpose                                             |
| ----------------------- | --------------------------------------------------- |
| `get_status`            | Machine status (temp, pressure, weight)             |
| `get_latest_shot_id`    | Most recent shot: id **and** its outcome metrics    |
| `list_recent_shots`     | Bounded walk back through history, summaries only   |
| `get_shot_data`         | Structured shot summary (default for analysis)      |
| `get_shot_raw_data`     | Complete time-series datapoints                     |
| `view_shot_graph`       | Interactive chart (MCP App with UI resource)        |
| `list_profiles`         | Machine's profiles, merged with bundled docs        |
| `get_profile_info`      | One profile: the machine's own definition plus docs |
| `get_machine_settings`  | Boiler/steam/scale config as the firmware sends it  |
| `get_maintenance_status`| Descale/backflush service log the machine keeps itself |
| `select_profile`        | **Write.** Switch profile; needs OAuth configured   |
| `upload_profile`        | **Write, not idempotent.** Save a new profile; needs OAuth configured |
| `delete_profile`        | **Write, destructive, irreversible.** Needs the exact name too |
| `get_dial_in_guidance`  | Expert dial-in system prompt                        |

App-only (`visibility: ["app"]`, not advertised to the model): `get_shot_raw_json`
and `get_previous_shot_json`.

## Data Format

Gaggiuino API returns values scaled by 10 (e.g., pressure 91 = 9.1 bar). One module undoes it:
`packages/shot-graph/src/scaling.ts`, exported as `@gaggiuino/shot-graph/scaling`.
- `SCALE_BY_10`: duration, pressure, targetPressure, temperature, targetTemperature, pumpFlow, weightFlow, targetPumpFlow, shotWeight, waterPumped, timeInShot
- Time is in 10ths of seconds (350 = 35.0s), and so is the shot's `duration`

The server and the chart both convert through `normalizeValue`, and neither
divides by itself. Before, the chart divided its own seven series and the
server kept a longer list, so a scaled field that reached the chart from the
longer list would have been drawn ten times too large. Now a field added to the
set reaches both. The chart's `seriesAt` takes only a field name in the set, so
a series the set does not scale does not compile. `analysis.test.ts` and
`tools.test.ts` run both consumers over the real captures and require the same
numbers.

The module imports nothing, because the server image copies it out of the
package without the rest of `src/` (see "Docker").

## Test coverage

Coverage is opt-in: plain `bun run test` does not compute it, and `bun run test:coverage`
(`turbo run test:coverage`) writes each package's `coverage/coverage-summary.json`.

`apps/server` is the only package with a coverage threshold, defined in `apps/server/vitest.config.ts`
(`coverage.thresholds`). Each `bun run test:coverage` run can rewrite those threshold numbers
upward as coverage improves — that is the ratchet working, not drift. If a run dirties
`vitest.config.ts`, commit the new numbers; never hand-edit them.

### The ratchet is a script, not `autoUpdate`

`scripts/coverage-ratchet.ts` raises the thresholds, and the root `test:coverage` script is what
calls it — after turbo has run the suites. Vitest's own `coverage.thresholds.autoUpdate` used to
do this and is deliberately off, for two reasons that both showed up as failing builds.

- **It wrote the measured percentage rounded to nearest, so a threshold could land above what the
  run that wrote it had just measured.** That is how PR #87 got
  `Coverage for lines (98.09%) does not meet global threshold (98.1%)` from a config written sixty
  seconds earlier: 98.1 was 98.09 rounded up, and no state of the tree could ever reach it. The
  error blames the code ("you reduced coverage") when the fix is to discard a generated file, and
  `autoUpdate` only ever raises, so nothing brings it back down. The script **floors** to a tenth
  of a point instead, which makes `threshold ≤ measured` an invariant of every write.
- **It ran wherever coverage ran, CI included.** The script is invoked only from the root npm
  script; CI calls `turbo run test:coverage` directly, so a CI run checks the committed thresholds
  and can never mutate them.

Running `bun run test:coverage` twice on an unchanged tree writes at most once — the second run
floors to the number already committed. If you ever do hit a threshold you did not set,
`git checkout apps/server/vitest.config.ts` and re-run.

`packages/ui`, `packages/design-system`, and `packages/shot-graph` are **intentionally
unthresholded**. Their coverage is the story render path measured by `bun run
test:stories:coverage` (see `.claude/rules/storybook.md`), not per-package unit coverage. Do not "fix" this by
adding empty test files just to get a `coverage/` directory — there is nothing to threshold there.

That has a cost the server feels. The four files the server runs from `packages/shot-graph` —
`scaling.ts`, `firstDrip.ts`, `pairing.ts` and `collapse.ts` — hold code that used to live in
`apps/server`, under its threshold. It moved so the chart could share it, and left the gate
behind. The files' own unit tests still run in `test`, and `analysis.test.ts` runs them through
the server, but no coverage gate fails on an untested branch in them. Putting them back under
the server's threshold (`coverage.include` with `allowExternal`) is an open decision, not an
oversight.

Where an assertion lives depends on what it needs, not on which package it is in:

- **Anything a browser has to resolve** goes in a story `play` function so it runs under
  `test:stories`. The token invariants in `packages/design-system` are the case that defines
  the rule — they assert what the *browser* computes for a token, which no headless runner can
  answer. The same goes for component behaviour: the retry loop in `ErrorState`, the
  visibility callback in `ShotGraph`, and the host hooks (through the fake host in
  `ShotGraphApp.stories.tsx` and `HostHooks.stories.tsx`) are `play` functions for exactly
  this reason.
- **Pure functions with no DOM** run under a plain `vitest run`. `packages/ui` and
  `packages/shot-graph` each have one, covering `layoutMode`, `toolResult`, `shape`, `download`,
  `describeRenderError`, `csv`, `shotData`, `contextSummary`, and `a11y` (the generated chart name
  and description, the markers it names, the comparison announcement and the keyboard readout). This is not a second
  test runner — it is the same vitest the story tests and `apps/server` already use, just without
  a browser it has no reason to boot.

  `packages/design-system` is in that list too, and the reason is worth spelling out because
  it looks like an exception: the thing the Chart accessibility story asserts is what a
  *browser* resolves `var(--chart-*)` to, so it is tempting to conclude the package needs no
  unit tests at all. There are **two** things worth asserting about `color.ts`, and
  only one of them needs a browser. Whether the palette clears its thresholds depends on what
  the browser resolves, and the story owns it. Whether the *ruler* is accurate does not
  depend on a browser at all, and the story structurally cannot answer it — it only ever asks
  "is this past the threshold?", so it cannot tell a correct 20 from a buggy 20.

  `color.test.ts` therefore lives next to the code it measures, and design-system has a
  `test` script. Putting those assertions in `packages/shot-graph` instead — a smaller diff,
  since that package already has a vitest project and already imports
  `@gaggiuino/design-system/color` — would pick the package by what is convenient
  rather than by what the assertion needs, which is the one thing this section says not to do.

- **What a build config does to the bundle** runs under a plain `vitest run` in
  `packages/vite-config`. `mcp-app.test.ts` runs real Vite builds of ext-apps in Node and
  checks what lands in the chunk. It needs no DOM, and it has no coverage script.

- **What a root dev script prints at the terminal** is tested on a real `bun` process, with
  `bun run test:scripts` (`vitest.scripts.config.ts`, `scripts/*.test.ts`). A stack trace and
  an exit status exist only at the process boundary, and root `scripts/` is in no workspace.
  The suite is not a turbo task. The scripts import fixtures from two packages, and a cached
  pass would need an input list for them, kept in step by hand. So `check` and CI's `test`
  job run it in full. Each refused `bun run shots` run also passes `--list --url` at a closed
  port. A script that wrongly accepts its flags then fails on a refused fetch, not on a
  Storybook build or a browser. A process test sees only whether a run was refused, so the
  parser lives in `scripts/story-shots-args.ts`, with no side effects, and the test also
  imports it and checks the values it returns. The fake machine's refusal of a port below
  1024 needs a user that is not root, so that one test skips where port 80 binds.

None of them has a `test:coverage` script, so none produces a `coverage/` directory and the
unthresholded rule above still holds. What does *not* belong anywhere is a jsdom harness for
components: if it renders, it belongs in a story.

### `.env.example` is checked against the code that reads it

`envExample.test.ts` asserts that every variable the server reads is documented in the
repo-root `.env.example`, and that the template's own values still parse to the defaults the
code declares. The same goes for each variable the root `docker-compose.yml` interpolates, such
as `GAGGIUINO_MCP_TAG`: compose reads it from the `.env` beside the compose file, so the
template must name it too. The test exists because PR #75 added four variables, updated README,
AGENTS.md, SECURITY.md, `server.json`, `turbo.json`, and `docker-compose.yml` — and missed the
one file the deployment path tells users to copy. Nothing failed; it took a backlog sweep to notice
(#77). A variable missing from that template is one most users never learn exists, and in that
case it was the auth token standing between a tunnelled `/mcp` and the public internet.

Two things about it are deliberate:

- **The variable list is scanned out of `src/*.ts`, never written down.** The test greps for
  `env.NAME`, which covers both `process.env.NAME` and the injected
  `Record<string, string | undefined>` that `loadServerConfig` and `loadSecurityConfig` take.
  A hand-maintained list would be the same thing that drifted, moved one file over.
  `turbo.json`'s `globalPassThroughEnv` looks like a tempting source and is not one — it also
  carries the two `PLAYWRIGHT_*` build variables, so using it would need an exclusion list,
  which is a hand-maintained list again. The compose variables are scanned the same way. The
  test parses the file as YAML and reads each `${NAME` or `$NAME` in a string value, because
  compose interpolates values only. So an inline comment never counts, and a block scalar line
  that starts with `#` does. The check runs in **both** directions: a
  documented variable nothing reads fails too, so a removed knob cannot linger in the template.
- **It lives in `apps/server` rather than in a root script**, against the pull of `.env.example`
  being a root file, because the assertions worth making are `loadSecurityConfig` /
  `loadServerConfig` / `parseLogLevel` actually returning an open `/mcp`, empty allowlists, and
  the declared defaults. A root script could only re-state those values, which is the same
  duplication the first rule exists to avoid.

That placement is what makes **`.env.example` in `globalDependencies` load-bearing rather than
tidiness**. Without it a PR touching only `.env.example` — precisely the #77 shape — leaves
`@gaggiuino/server#test` out of `turbo run test --affected` and the gate never runs. Verified by
measuring it: with the entry removed, an otherwise-clean tree with a dirty `.env.example` reports
`@gaggiuino/server#test affected: false`; with it, `true`. The cost is that every task's cache
key now moves when `.env.example` does, which is a file that changes about twice a year.

The rule is general, and `rootInputs.test.ts` enforces it. `version.test.ts` reads the root
`package.json` and `server.json`, so both are global dependencies too (#250). So are
`docker-compose.yml`, which `envExample.test.ts` scans, and `.dockerignore`, which
`runtimeImports.test.ts` reads. The test scans `src/` for relative paths that leave the
package, the same way `envExample.test.ts` scans for variables, and fails for each one
`globalDependencies` does not name. A `$TURBO_ROOT$/...` task
input is not the fix: it moves the task's hash, but `--affected` ignores it. Measured with turbo
2.10: a PR that edits only the root `package.json` schedules `server#test` with the global
dependency and not with the task input. The cost is small. A release already moves `server.json`,
and a root dependency bump already moves every hash through the lockfile.

`.tool-versions` is a global dependency for a different reason: no test reads it, but it picks
the Node that runs the packages' vitest suites and every coverage run. Turbo does not hash which
Node runs a task, so without it a Node upgrade would replay results measured on the old one.

`bun run coverage:summary` (`scripts/coverage-summary.ts`) globs every `apps/*/coverage/coverage-summary.json`
and `packages/*/coverage/coverage-summary.json`, plus `coverage-stories/coverage-summary.json` when
present, into one markdown table. Packages without a report (no tests, or coverage not run) are
simply absent from the table. It also diffs against a `coverage-baseline/` directory when one
exists. `.github/workflows/ci.yml`'s `check` job downloads the reports that `test` and `stories`
upload, restores that baseline from cache before calling this script, and re-saves it after main
pushes, so PR job summaries show deltas vs `main`.

## Verification sweep

Run this gate before declaring a task complete or opening a PR.

`CONTRIBUTING.md` is the short version for people. It links to this section and four others
by heading anchor, so a renamed or moved heading needs its link changed there too.

```bash
bun run check              # lint + test + typecheck + build + knip + boundaries + size + script tests
bun run check:affected     # same, but only test, typecheck and build are scoped to the diff
bun run knip               # Dead code / unused export analysis
bun run test:stories       # Every story renders in headless Chromium (needs Playwright browsers)
docker compose -f docker-compose.yml -f docker-compose.build.yml build   # Image builds from current sources
```

## Commands

```bash
bun install               # Install all deps (workspace-aware)
bun run build             # Build all packages (via Turborepo)
bun run build:affected    # Build only packages affected by the diff
bun run test              # Run all tests (via Turborepo)
bun run test:coverage     # Run tests with coverage (apps/server only has thresholds)
bun run coverage:summary  # Aggregate coverage-summary.json reports into a markdown table
bun run size              # Assert the bundle and agent-notes budgets (--strict to require the bundle)
bun run test:stories      # Run every Storybook story as a Vitest browser-mode smoke test
bun run test:stories:coverage # Same, plus render-path coverage into coverage-stories/
bun run test:scripts      # Run the root dev scripts (fake-machine, shots) as processes
bun run typecheck         # TS across every workspace package
bun run typecheck:affected # Typecheck only packages affected by the diff
bun run lint               # Biome, repo-wide (NOT `turbo run lint` — infinite loop)
bun run lint:fix           # Biome, applying fixes
bun run boundaries         # turbo boundaries (tag-based layering check)
bun run check              # lint + test + typecheck + build + knip + boundaries + size + script tests
bun run check:affected     # same, but only test, typecheck and build are scoped to the diff
bun run dev                # Dev mode (via Turborepo)
bun run storybook          # Storybook on port 6006 (via Turborepo)
bun run build-storybook    # Static Storybook build to apps/storybook/storybook-static/
bun run shots --list       # List story ids
bun run shots <id>...      # Screenshot stories to PNGs under gitignored story-shots/
bun run fake-machine       # Serve recorded /api/* payloads on :8080 (--port N); no hardware needed

# Server only
cd apps/server
bun run start        # Start server
bun run dev          # Watch mode
bun run test         # Run server tests

# Rebuild the shot-graph MCP App single-file HTML
cd packages/shot-graph
INPUT=app.html bunx vite build

# Regenerate JSON schemas (after changing Zod schemas in loader.ts)
cd apps/server
bun run generate-schemas

# Regenerate the advertised tool contract (needed after any intended change to
# a tool's name, title, description, annotations, _meta, or schemas — the diff
# is the list of host permission grants the change invalidates)
cd apps/server
bun run generate-tool-contract

# Docker — default compose pulls ghcr.io/ljcl/gaggiuino-mcp; the override builds from source
docker compose up -d                                                     # published image
docker compose -f docker-compose.yml -f docker-compose.build.yml build   # local build
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d
docker compose logs -f
```

## Turborepo

A `topo` transit node in `turbo.json` makes `test` and `typecheck`
cache-invalidate when upstream JIT packages change source. JIT packages
(`ui`, `design-system`) export raw TypeScript; only `shot-graph` produces a
build artifact (the single-file HTML bundle via Vite). The server has no build
step.

`test` and `test:coverage` also depend on `^build`. This is load-bearing, not
belt-and-braces: `server.ts` resolves `@gaggiuino/shot-graph/app.html` at module
load, and that export points at `dist/`, so `apps/server`'s tests cannot even
import the module until shot-graph has been built. Without the dependency,
`turbo run test build` is free to start `test` first and fail on a clean
checkout.

Every cached package task, `topo` included, leaves `AGENTS.md` and `CLAUDE.md`
out of its inputs. A package's notes sit in its folder, so without that a notes
edit moves the hash of every task in the package, and through `topo` and
`^build` every task after it. One line added to
`packages/design-system/AGENTS.md` moved all twenty package task hashes. With
the excludes it moves none. `--affected` still schedules those tasks, because it
picks packages by the files that changed, but a warm cache answers them.
`scripts/agent-notes.ts` fails a cached task that drops the excludes.

Biome runs as a root task (`//#lint`) — fast enough not to need decomposing.
Knip runs as a root task (`//#knip`) too: it is a whole-graph dead-code
analyzer, not something that decomposes per-package. `.github/workflows/ci.yml` runs knip as
part of the turbo `test` job, plus an informational JSON summary into the job summary.
`--affected` schedules a root task only when a root file changed, so a diff inside one package
would skip both. CI's PR path and `check:affected` therefore run them without `--affected`.

The `react`, `test`, and `turborepo` lint domains are active and were verified
firing (`useJsxKeyInIterable`, `noFocusedTests`, `noUndeclaredEnvVars`).
`nursery.preset` is set to `recommended` but grants **no** rules under Biome
2.5.14, the version root `package.json` pins. Re-checked at that version: a
`setTimeout("…")` call stays silent under the project config, fires through
`--only=nursery/noImpliedEval`, and fires once the config names the rule. This
holds although `biome explain noImpliedEval` reports the rule as recommended.
Nursery rules appear to be opt-in by name regardless of preset, which is
reasonable for unstable rules. The key is kept for forward compatibility, but do
not read it as nursery coverage: there is none. Enable a specific nursery rule
by naming it explicitly if you want it. Re-check this after a Biome bump.

Storybook uses co-located stories: story files in `packages/` are excluded from
the root `build` inputs (`!**/*.stories.{ts,tsx,mdx}`) so story edits do not
bust unrelated build caches.

Package boundaries are enforced via `turbo boundaries`. Five tags: `app`,
`mcp-app`, `shared-ui`, `design-system`, `config`. Apps cannot cross-import,
mcp-apps cannot cross-import, `design-system` sits at the bottom. There is no
`shared-data` tag. Code that the server and the chart share lives in
`packages/shot-graph` and is a package export: `./scaling`, `./firstDrip`,
`./pairing` and `./collapse` at runtime, and `./phases`, `./normalize` and
`./fixtures` for the server's agreement tests.

Do NOT change root `lint` to `turbo run lint` (infinite loop).

## Docker

Built via `turbo prune @gaggiuino/server --docker`. The build stage uses
`--filter=@gaggiuino/server^...` to build only the server's workspace
dependencies (the shot-graph MCP App), excluding the server itself since it is
JIT. The runner is distroless and runs as UID 65534 with no shell.

The server resolves the MCP App at runtime via
`createRequire(...).resolve("@gaggiuino/shot-graph/app.html")`, so the package
must declare an `./app.html` export and a `dist/` build output, and the runner
stage must `COPY` that `dist/` explicitly.

The server also imports `@gaggiuino/shot-graph/scaling`, `/firstDrip`,
`/pairing` and `/collapse` at runtime. The runner copies those four files out of
`src/`, and not the rest of it, which is the app's React code. So `scaling.ts`
must import nothing, `firstDrip.ts` and `pairing.ts` only `scaling.ts`, and
`collapse.ts` only `pairing.ts`. A new runtime import from the package needs
its own `COPY`. Without it the server cannot start, and
`scripts/image-smoke.sh` fails the build leg. `runtimeImports.test.ts` fails
first, in `bun run check`. It follows the imports from the image's entry
points and checks each file against the Dockerfile's `COPY` lines and
`.dockerignore`, and each package against the server's `dependencies`.

**The image installs the server's runtime closure and nothing else** — four npm
packages (`@modelcontextprotocol/server`, `@modelcontextprotocol/core`, `zod`,
`yaml`). `turbo prune` keeps shot-graph, ui, design-system and vite-config in the
workspace because the server depends on shot-graph, and a plain `--production`
install then brings in all of *their* `dependencies`: 182 packages in 5.0.0,
including React, Vite, esbuild and the v1 SDK with a vulnerable `fast-uri`, none
of which the server loads. So `prod-deps` empties those packages' dependency
fields in-stage, re-resolves with `--lockfile-only`, then installs. It is
deliberately not `--filter @gaggiuino/server`, which keeps React and the v1 SDK
for the same reason. The repo's own manifests are untouched, so knip and
Dependabot's `fix(deps)`/`chore(deps)` split see what they always did.

The turbo version installed in the toolchain stage is read from root
`package.json`, so a Dependabot turbo bump cannot drift from the image. The Bun
base image version is pinned separately in the two `FROM oven/bun:` lines and is
watched by Dependabot's docker ecosystem (`.github/dependabot.yml`). Those pins
must stay equal to root `package.json`'s `packageManager`, which is what CI
installs Bun from — a skew means the tests run on a different runtime than the
one that ships. Dependabot only bumps the image side, so `ci.yml`'s **Bun
version skew** step fails the build when the two disagree; fix it by bumping
`packageManager` to match.

`*.local.yaml` is excluded from the build context — those files carry personal
equipment configuration and must never be baked into a published image. Users who
want them mount them read-only over `/app/apps/server/src/data/`; the commented
`volumes:` block in `docker-compose.yml` is the template.

### Compose files

`docker-compose.yml` consumes the published image
(`ghcr.io/ljcl/gaggiuino-mcp:${GAGGIUINO_MCP_TAG:-latest}`) and has no `build:` key, so a
fresh host runs the server without a checkout. `docker-compose.build.yml` is the override
that adds `build:` back for local source builds; it tags the result `:dev` and sets
`pull_policy: build` so compose can never silently substitute a pulled image for one you
meant to build. Keep the two files' service name in sync — the override merges by service
name, and a rename breaks the build path silently.

Deliberately **not** an auto-loaded `docker-compose.override.yml`: that would make every
`docker compose up` on a checkout build from source, which is the behaviour this change
moves away from.

### Verifying the image locally

`docker-compose.yml` uses `network_mode: host`. On a Linux Docker host the
container shares the host's network, so the server's port is a host port.
Docker Desktop runs containers in a VM, and it carries a host-network port
through to the Mac only when its host networking setting is enabled (4.34 and
later). So on a Mac, `curl http://localhost:8000/health` can fail even when the
container is perfectly healthy — do not read that as a broken image. Check the
container's own view instead, which works with the setting on or off:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
docker inspect --format '{{.State.Health.Status}}' gaggiuino-mcp   # -> healthy
docker exec gaggiuino-mcp /usr/local/bin/bun --eval \
  'fetch("http://localhost:"+(process.env.PORT||"8000")+"/health").then(r=>console.log(r.status))'
```

The image's own HEALTHCHECK reads `PORT` the same way. Under host networking,
changing `PORT` is how a user avoids a clash, and a probe pinned to 8000 reported a
container serving on another port as unhealthy.

The runner's files are **root-owned** and the process runs as 65534, so it can
read its code and cannot rewrite it; compose adds `read_only: true`,
`cap_drop: [ALL]` and `no-new-privileges`. That holds because the server persists
nothing to disk. If something ever needs a writable path, add a `tmpfs` for that
path rather than relaxing either. `.dockerignore` also drops the test-only
modules (`mcpTestClient.ts`, `toolContract.ts`, `tool-contract.json`) and the
contract generator that imports them. From `apps/server/scripts/` the runner
copies one file, `hash-passphrase.ts` (below), not the folder. The generators
write into `src/`, which is root-owned in the image, so they have nothing to do
there.

The runner has no shell, so `docker exec ... /bin/sh` fails by design; exec the
bun binary directly (it is the image's ENTRYPOINT) as above.

The same entry point is how an operator with no checkout makes
`MCP_OAUTH_PASSPHRASE_HASH`, which the built-in authorization server refuses to
start without. The Quick Start promises nothing to clone, so the runner copies
`apps/server/scripts/hash-passphrase.ts`, and the README runs it there:
`docker run --rm -i ghcr.io/ljcl/gaggiuino-mcp run apps/server/scripts/hash-passphrase.ts >> .env`.
Two things about it are load-bearing:

- **`-i`, never `-t`.** A TTY merges the prompt and the echoed passphrase into
  stdout, so `>> .env` stores the passphrase itself.
  `HASH_PASSPHRASE_IMAGE_COMMAND` in `mcpAuth.ts` is the canonical copy of the
  command. Both startup refusals quote it, and `oauth/passphrase.test.ts` holds
  `.env.example` and `server.json` to it and checks its image against
  `server.json`'s OCI identifier. The README, this file and
  `scripts/image-smoke.sh` repeat it, and nothing checks those copies. A test
  on the README would make it a global dependency, so every README edit would
  move every task's cache key.
- **The script loads the modules in a different order from the server.** It
  enters through `oauth/passphrase.ts`, which imports `mcpAuth.ts`, so
  `mcpAuth.ts` runs first. A module-level read of a `passphrase.ts` `const`
  there throws before the binding exists, and only the script dies.
  `oauth/passphrase.test.ts` runs the script for that reason.

`scripts/image-smoke.sh IMAGE` is the same check CI runs on every image build, and
it works on a Mac because it publishes the port instead of using host networking:
healthy, `/health`, `server/discover`, a `tools/list` equal to
`tool-contract.json`, a non-empty `resources/read ui://shot-graph/app.html`, and
the passphrase hasher printing one hash line, and nothing else, on stdout.
`docker.yml` runs it on each build leg **before** the push build, so a runtime-only
break (a missing `COPY`, a `.dockerignore` rule that reaches something the server
imports) fails the leg and the merge job tags nothing. It needs only docker, curl
and jq, which keeps it inside the rule that a job holding `packages: write` runs no
dependency code. The script is checked out from the workflow's own commit, not
the built ref, so a backfill of a tag that predates it still runs it.

## CI

`.github/workflows/ci.yml` runs on every pull request against `main`, every push to `main`, and
a weekly schedule. `test` and `stories` run side by side, and `check` reports both.

- **`test`** — checkout, the composite `.github/actions/setup` action (Bun, Turborepo cache,
  `bun install --frozen-lockfile`), a **Bun version skew** guard asserting root
  `package.json`'s `packageManager` matches the Dockerfile's `oven/bun` base tags, then
  Biome as a dedicated step outside turbo
  (`bun run lint --reporter=github`) so its GitHub reporter's `::error`/`::warning` annotations
  land inline on the PR diff — a turbo task-name prefix would stop GitHub parsing them. PRs then
  run `turbo run test typecheck build --affected` against the PR's base commit
  (`TURBO_SCM_BASE`), then knip unscoped, plus `turbo boundaries`; pushes to `main` run the same
  tasks unscoped (full check). Both continue with `bun run test:scripts`,
  `turbo run test:coverage`, an upload of the coverage reports, the bundle and agent-notes budgets, and an
  informational knip JSON summary into the job summary.
- **`stories`** — the setup action, Playwright Chromium setup, `turbo run test:stories:coverage`,
  and an upload of its coverage report.
- **`check`** — needs both. It downloads the two coverage uploads, restores the cached `main`
  baseline, publishes `coverage:summary` into its job summary with a delta vs that baseline, and
  saves a new baseline on `main` pushes when both jobs passed. Then it fails unless both passed.
  It is the required context; see "Required status checks".
- **`audit`** — `bun audit --audit-level=high`. Advisory (`continue-on-error`) on PRs and `main`
  pushes; hard-failing on the weekly `schedule` trigger, where **`audit-issue`** opens (or
  comments on) one "Weekly dependency audit is failing" issue and closes it when the run passes
  again. That job holds `issues: write` and runs no dependency code.

  **The scheduled run is only a signal while it is normally green.** It was red for eight weeks
  straight, and four new advisories arrived without changing anything anyone could see — while
  fixed versions sat inside the existing ranges the whole time. Nothing else lifts a transitive
  pin in `bun.lock` (Dependabot does not maintain it, and a plain `bun install` keeps existing
  pins), so the fix is `bun audit fix` and a committed lockfile. An advisory with no in-range fix
  is accepted in `.github/audit-ignore.txt` with a reason and a **review date**; on that date the
  entry stops applying and the run goes red again, so the list cannot grow into the standing
  failure it exists to prevent.

  Most direct dependencies here are exact pins, so `bun audit fix` also rewrites `package.json`.
  It moves only the packages an advisory names. Storybook publishes its packages in lockstep, and
  the fix for #291 moved `storybook` and two addons to 10.6.2 while the rest of the family stayed
  on 10.6.0. Move the rest of such a family to the same version by hand, then run `bun install`.
  A bump that reaches the server's `zod` or MCP SDK can reshape the advertised schemas (#222), so
  regenerate `tool-contract.json` and check that it did not move.

### The turbo cache persists per job

The setup action restores `.turbo/cache` under one key per workflow, job and commit, and the
cache action saves it again when the job succeeds. Cache entries are immutable. The key used to
be one per commit for every job, so the first job to finish took it and the others logged
"Unable to reserve cache". That was `audit`, which runs no turbo task, so `check` (now `test`)
never kept a cache and every task ran cold (#250). `audit` now passes `turbo-cache: "false"`,
`check` installs Bun alone, and a new job gets its own key from `github.job`. A matrix job
does not: its legs share one `github.job` and would race for one key. No matrix job uses the
setup action, and one that does must pass `turbo-cache: "false"` or give each leg its own key
first.

Three rules keep a persisted cache honest:

- **It is bounded by age.** Each save carries every entry it restored, so the cache would grow
  with every commit. The setup action sets `TURBO_CACHE_MAX_AGE=7d`, and turbo removes older
  entries at the start of each run. Turbo reads the age from the file's mtime, and the cache's
  tar keeps mtimes through a save and a restore. An entry still in use is rebuilt once a week.
- **`--affected` needs an explicit base.** The checkout has no local `main`, only
  `origin/main`, so turbo could not resolve its default base. It logged "Failed to resolve base
  ref 'main'" and ran every task. The PR step sets `TURBO_SCM_BASE` to the PR's base commit.
- **A task is keyed on every file it reads.** Turbo hashes a package task on that package's own
  files. A root file that a package's tests read must be a global dependency, or a cached pass
  outlives an edit to it. "`.env.example` is checked against the code that reads it" has the
  rule and the test that enforces it.

### Chromium's system packages are cached per runner image

The story tests need Chromium and the system packages it links against.
`playwright install chromium --with-deps` installed both, and the browser cache helped only the
first half. On a hit it still ran `apt-get update` and downloaded the same fonts on every run. On
run 46605718273 the step took 25 s, and the update and the download were 11 s of that (#193).

The two halves now have separate caches. The browser is keyed on the Playwright version, as
before, and a plain `playwright install chromium` is a no-op on a hit. The system packages are
keyed on the Playwright version and the runner image (`ImageOS`, `ImageVersion`), because what apt
must add depends on what the image already has.

- **On a miss**, the full `install-deps` runs. The step compares `dpkg-query` before and after it,
  and `apt-get download`s the packages it added or upgraded into the cache.
- **On a hit**, the step installs the cached `.deb` files with no `apt-get update` and no
  download. The set is everything one install changed, so its dependencies are already on the
  image or in the set, and apt needs no package lists.
- **The cache is a shortcut, not the authority.** After the offline install,
  `playwright install-deps --dry-run chromium` checks the host against Playwright's own package
  list. It simulates the install and exits 1 when anything is missing, and any gap falls back to
  the full install. apt refuses a downgrade under `-y`, so a stale entry cannot roll a package
  back.

### A job that holds a write credential runs no dependency code

No job that references `secrets.*`, requests `id-token: write`, or holds a write permission
may run `bun`, `bunx`, `node`, or a package script. The unit of isolation is the **job**, not
the step: a job's secrets reach the runner at job start, every step has passwordless `sudo`,
and a process an earlier step left running outlives it — so "the token is only exposed to the
last step" is not a boundary.

Two workflows are split for this, and each split names what it protects:

- **`dependabot-autofix.yml`** — `fix` runs `bun install` and `lint:fix` on the bumped
  versions with a read-only token and uploads a patch. `push` holds `DEPENDABOT_PAT` (the
  owner's), checks the patch as data (modifications only; `bun.lock` and formatted source
  only; never `.github/**`, a manifest, or tool config), applies it with `git`, and pushes
  through a credential helper so the token is never on a command line. `fix` also runs
  `setup-bun` with `no-cache`: a `pull_request_target` run saves caches into main's scope.
- **`storybook.yml`** — `build` runs the install and the Storybook build; `deploy` runs only
  GitHub's Pages actions. `id-token: write` mints an OIDC token the MCP registry accepts, from
  any of the owner's repositories, as the right to publish `io.github.ljcl/*`.

`docker.yml`'s build legs hold `packages: write` and do install dependencies, but only inside
BuildKit `RUN` steps, which see none of the runner's environment, files, or login. That is the
exception the rule allows, and a `run: bun ...` step added to those legs would break it.

`publish-mcp.yml` holds `id-token: write` and must run two binaries it did not build.
mcp-publisher spends the token, and the job checks its signed checksum first. cosign does that
check. It comes from `sigstore/cosign-installer`, which is pinned by SHA and checks the cosign
binary against a digest the action holds. Both run in the job that holds the token, so both
can reach it. The job runs only on a `v*` tag, so no CI run tries a Dependabot bump of that
action before a release does. "Releases" has the steps.

`codeql.yml` analyses the `actions` language too, which flags a privileged checkout of PR code
statically.

### Bundle size budget

`scripts/bundle-size.ts` asserts raw and gzip ceilings on
`packages/shot-graph/dist/app.html` — the body re-sent as the `ui://shot-graph/app.html`
resource on every render — and prints a markdown table for the job summary. Budgets sit
~10% over the measured size; raising one is a deliberate one-line diff.

Two details are load-bearing. It runs **outside turbo** so the markdown reaches the job
summary without a task-name prefix on every line (same reason Biome does). And the CI step
builds shot-graph explicitly before calling it with `--strict`, because the PR path runs
`--affected` and would otherwise skip the build — the default is lenient so
`check:affected` does not fail locally, but a gate that silently no-ops in CI is not a gate.

One trim lives in the build config, not in a dependency choice. ext-apps 1.7.5 converts an
app tool's schema with a dynamic `import("zod/v4")`. The single-file build inlines dynamic
imports, so all of zod shipped, every locale included: a quarter of the bundle, for a path
this app never runs. `extAppsZodShim` in `packages/vite-config/mcp-app.ts` sends that one
import to `toJSONSchema` alone (#255). `mcp-app.test.ts` builds the real ext-apps. It checks
that the locales stay out and the conversion still works, and it fails when ext-apps stops
importing zod dynamically, which is when the shim can go. If the shim stops matching, the
bundle grows by ~290 kB and the budget fails. The test builds both ext-apps entries, the main
one and the `/react` one the shot graph imports, because each carries its own copy of the
import. It builds them from `packages/vite-config`'s own ext-apps pin, so that pin must move
with the ones in `packages/shot-graph` and `packages/ui`. Nothing checks that. In vite-config
ext-apps is a development dependency, and in the other two a production one. Dependabot
groups the two types apart, so one bump may not move all three. No test runs the shimmed
bundle in a browser: Storybook does not build with `mcpAppConfig`.

Why recharts is not being replaced, with the measured per-dependency split, is recorded in
`docs/plans/2026-07-27-shot-graph-bundle-budget.md`.

The same script checks the agent notes, through `scripts/agent-notes.ts`,
which also runs alone. The root `AGENTS.md` loads in every session, so it has a
budget like the bundle's. Each file that Claude Code loads on demand, a nested
`AGENTS.md` or a file in `.claude/rules/`, must stay under 40,000 characters,
because past that limit Claude Code gives only the start of the file. The other
checks each find a note that does not load where it should. Nothing else
reports that fault, because the agent works on without the record. The script
fails when:

- a nested `AGENTS.md` has no `CLAUDE.md` link to it;
- the frontmatter of a rule does not parse, or has no `paths`, so Claude Code
  loads the rule into every session. `paths` may be a list or a comma-separated
  string, the two forms Claude Code accepts;
- a pattern in `paths`, or one alternative of a brace group in it, matches no
  file;
- a rule names a source file in backticks, and its `paths` do not load the rule
  for that file. A record that binds a file must load for it. When a mention
  binds nothing in the file, the rule lists it under `not-loaded-for` in its
  frontmatter, with the reason. Claude Code reads only `paths` and strips the
  frontmatter, so the reason costs no context;
- a note loads for a file, and no row of the index at the top of this file
  leads to the note for that file;
- a cached turbo task, or a workflow path filter, counts the notes files (see
  "Turborepo").

### Required status checks

Branch protection requires three contexts, applied by `scripts/setup-branch-protection.sh`:
`check` (ci.yml), `docker` (docker.yml), and `pr-title` (pr-title.yml).

`docker` is an aggregate job that reports the matrix build's result rather than the build
legs themselves — a matrix job's status context embeds its parameters (`build (linux/amd64,
ubuntu-latest)`), so requiring those directly would leave protection waiting forever on a
context that stops reporting the day a runner label changes. It passes on `skipped`, which
is the docs-only PR case the `changes` path filter exists to produce.

`check` is an aggregate too (#192). The story tests moved out of it into `stories`, which runs
beside `test`, and the aggregate kept the name, so branch protection needed no change. It runs
with `!cancelled()`: a job skipped because a job it needs failed reports success, and a required
context would then pass a red build. Unlike `docker`, it does not pass on `skipped`, because
neither job it needs has a path filter. Do not require `test` or `stories` directly. `check`
already fails when either does.

Both aggregates keep one gap, on purpose. On a cancelled run `!cancelled()` is false, so the
aggregate does not run, and a job skipped by its condition can count as passed. So a run that
someone cancels by hand may leave `check` and `docker` green on that commit. This is not
verified on GitHub. `always()` would close the gap, but then a cancel could not stop the
aggregate, and each of its steps would need its own `always()` as well. A new push starts a new
run with its own contexts, so the gap lasts only while that commit is the head.

`check` also installs Bun alone, not the setup action. It runs one script that imports only
`node:` modules, and it starts after both jobs end, so its setup time is added to the wall time
of the required context.

`pr-title` runs on `pull_request_target`; its check run still attaches to the PR head SHA,
so requiring it works (verified against the live API).

Since 2 December 2026, GitHub blocks `pull_request_target` by default in a public repository
unless an Actions event policy allows it. A blocked run fails at startup with no jobs and
cannot be re-run, so `pr-title` never reports and every PR stays `blocked`. The two Dependabot
workflows stop the same way. The repository's policy (**Settings → Actions → Policies**) allows
the event for `pr-title.yml`, `dependabot-auto-merge.yml` and `dependabot-autofix.yml`, by
path, and step 5 of `scripts/setup-branch-protection.sh` applies it. Two edits break it, and
no test fails for either. A renamed file falls out of the policy. A new trigger in one of the
three files is blocked, because the policy's event rule is an allowlist for the files it
targets. A `pull_request_target` run uses `main`'s copy of the workflow, so the break shows
only after the PR merges. Change step 5 in that PR, and update the policy when it merges.

Only `GITHUB_TOKEN` is required for `ci.yml` itself. Docker publishing (`docker.yml`),
release-please (`release-please.yml`), and the MCP registry publish (`publish-mcp.yml`) are
live — see Releases below. So is the Storybook Pages deploy (`storybook.yml`): the repo is
public and Pages builds from Actions, so a red run there is a real regression to chase.

## Testing the MCP endpoint

```bash
# Health check
curl http://localhost:8000/health

# 2026-07-28: stateless, no initialize — one POST per request
curl -X POST http://localhost:8000/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: server/discover" \
  -d '{"jsonrpc": "2.0", "id": 1, "method": "server/discover", "params": {"_meta": {"io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "1.0"}}}}'

# A 2025-era initialize is refused: HTTP 400, -32022, data.supported ["2026-07-28"]
curl -X POST http://localhost:8000/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1.0"}}}'
```

## Environment Variables

| Variable              | Default                  | Description                                       |
| --------------------- | ------------------------ | ------------------------------------------------- |
| `GAGGIUINO_URL`       | `http://gaggiuino.local` | Gaggiuino machine URL                             |
| `PORT`                | `8000`                   | Server port                                       |
| `HOST`                | `0.0.0.0`                | Bind address                                      |
| `MCP_PUBLIC_URL`      | _(unset)_                | Public https origin, no path. With `MCP_OAUTH_SECRET`, enables OAuth; it plus `/mcp` is advertised as the `resource` |
| `MCP_OAUTH_SECRET`    | _(unset)_                | ≥32-char signing key for self-issued tokens; keep it stable across restarts |
| `MCP_OAUTH_PASSPHRASE_HASH` | _(unset)_          | scrypt hash for the consent page. Required when the built-in AS runs; `docker run --rm -i ghcr.io/ljcl/gaggiuino-mcp run apps/server/scripts/hash-passphrase.ts`, or `bun run hash-passphrase` in a checkout after `bun install` (see Docker) |
| `MCP_OAUTH_ISSUER`    | _(unset)_                | External issuer to delegate to. Resource-server-only mode; refuses the two above |
| `MCP_ALLOWED_ORIGINS` | _(empty)_                | Browser origins allowed on `/mcp`; `*` allows any |
| `MCP_ALLOWED_HOSTS`   | _(empty)_                | `Host` values to accept; empty disables the check |
| `LOG_LEVEL`           | `info`                   | `debug`/`info`/`warn`/`error`/`silent`            |

Adding a variable here means adding it to `.env.example` too — that is the file users copy,
and `envExample.test.ts` fails the build if the two disagree in either direction. See
AGENTS.md ".env.example is checked against the code that reads it".

## Backlog and issue tracking

Improvements and changes are tracked as GitHub Issues and triaged on the
"gaggiuino-mcp backlog" Project board (https://github.com/users/ljcl/projects/2).

- Labels: `type:*` mirrors Conventional Commit types (feat, fix, perf, refactor,
  docs, test, chore, ci); `area:*` maps to monorepo packages (server, mcp-app,
  ui, design-system, ci-release, docker, repo).
- Priority (P1/P2/P3), Effort (S/M/L), and Status live as Project board fields,
  not labels, so triage data is not duplicated across two systems.
- Link PRs with `closes #N`; the PR title is the Conventional Commit that
  release-please turns into a release.
- After an epic, breaking change, or wide refactor merges, run the
  `backlog-sweep` skill.

### Editing the project board

To edit the board, follow step 5 of the `backlog-sweep` skill
(`.agents/skills/backlog-sweep/SKILL.md`). It has the commands for a local
session and for a cloud or iOS session, and the ids of the board and its
fields.

## Releases

Releases are automated by release-please (`.github/workflows/release-please.yml`).

- PRs are squash-merged, so the **PR title becomes the only commit on `main`**. The PR
  title therefore must be a Conventional Commit, or release-please sees no releasable
  change and silently skips (the run still reports success). The `pr-title.yml` workflow
  enforces this on every PR, and the repo squash setting is pinned to `PR_TITLE` so the
  title is always what lands. Branch commits can be messy; only the PR title matters.
- Use Conventional Commits: `fix:` gives a patch bump, `feat:` a minor bump,
  `feat!:` or a `BREAKING CHANGE:` footer a major bump. `chore:`, `docs:`, `refactor:`,
  and `ci:` are valid titles but produce no release.
- release-please opens a `chore: release X.Y.Z` PR that bumps root `package.json`,
  the top-level `server.json` version, and `CHANGELOG.md`. (The OCI package tag inside
  `server.json` is NOT templated — `publish-mcp.yml` stamps it from the git tag at
  publish time, since release-please's json updater cannot rewrite part of a string.)
- Merging that PR pushes the `vX.Y.Z` tag (via the `RELEASE_PLEASE_PAT` secret), which
  triggers `docker.yml` to publish `ghcr.io/ljcl/gaggiuino-mcp:X.Y.Z`, `:X.Y` and `:latest`, and
  `publish-mcp.yml` to publish `server.json` to the MCP registry via GitHub OIDC.
  The registry proves image ownership by pulling the GHCR image and checking its
  `io.modelcontextprotocol.server.name` label (set in `apps/server/Dockerfile`, must
  match `name` in `server.json`); `publish-mcp.yml` therefore polls GHCR until
  `docker.yml`'s manifest exists before publishing.
- That GHCR wait distinguishes three states, and the distinction is the whole point.
  The **existence** poll is authenticated (GHCR creates packages private even under a
  public repo, so an unauthenticated poll answers `unauthorized` forever and times out
  blaming a Docker run that succeeded). Once the manifest exists, a second request with
  an **anonymous** pull token decides: 200 proceeds, 401/403 fails immediately telling
  you to make the package public, 404 retries briefly for tag propagation. Package
  visibility is UI-only — GitHub exposes no REST endpoint for it.
- **`publish-mcp.yml` verifies mcp-publisher before it unpacks it.** The registry rejects
  stale publisher binaries, so the job installs the latest release, not a pinned one. The
  job gives that binary its OIDC token, so a swapped binary could publish as
  `io.github.ljcl/*`. The step resolves latest to one tag and downloads three files from
  that release: the tarball, the checksums file, and the cosign bundle for the checksums
  file. cosign checks that the registry's own `release.yml`, at that tag, signed the
  checksums file. `sha256sum` then checks the tarball against it (#195). A hash pinned in
  this repo would be stronger against a bad registry release, but it would break the
  publish each time the registry moved on. If the registry changes how it names or signs a
  release, the step fails and the binary does not run. The fix is an edit to the step and a
  new tag, because a re-run uses the workflow as it was at the tag. A failed download is
  usually not that: the registry uploads a release's files some minutes after the release
  is published, and a re-run fixes it. The step's error says so.
- **`latest` moves only on a `v*` tag push.** A main push publishes `edge` and
  `main-<sha>`. `latest` is what the README and `docker-compose.yml` default to, and it
  used to be the main build: the `refactor!` that became 5.0.0 was `latest` before any
  release said so. `flavor: latest=false` matters as much as the explicit rule, since
  metadata-action otherwise adds `latest` to every semver tag, backfills included. The
  release commit is built twice (main push, then tag push); both digests carry the same
  source, and removing the first would race the tag build for `edge`.
- Published manifests carry supply-chain attestations: an SPDX SBOM and max-mode
  provenance per architecture from BuildKit, plus a Sigstore-signed provenance statement
  for the multi-arch index pushed to GHCR as a referrer. Verification commands are in
  `SECURITY.md`.
- Manual `git tag vX.Y.Z` still works as a fallback; both `docker.yml` and
  `publish-mcp.yml` trigger on `v*` tags regardless of how they are created.
- Commits that only touch `docs/`, `.agents/`, or `.claude/` are excluded from release
  parsing (`exclude-paths` in `release-please-config.json`), so a mislabeled `fix:` on a
  planning doc cannot cut an empty release. A commit touching excluded and non-excluded
  paths still counts.
- Dependabot uses `fix(deps):` for production npm deps and Docker base images (they ship
  inside the published image, so a bump must cut a patch release to reach users) and
  `chore(deps)`/`chore(ci)` for dev tooling and GitHub Actions (no shipped artifact, no
  release). The npm groups are split by dependency-type so one grouped PR never mixes
  the two prefixes.
- **A Dependabot merge must run the pipeline, or `fix(deps)` means nothing.**
  `dependabot-auto-merge.yml` arms auto-merge with `DEPENDABOT_PAT`, because the merge is
  made by whoever armed it and a `GITHUB_TOKEN` push starts no workflow. Armed that way,
  seven merged bumps got no CI, no image and no release-please run, and a `fix(deps)`
  took 34 days to reach a release. Every ecosystem sets `cooldown: 3 days`, since patch
  and minor bumps merge minutes after opening and CI is their only review.
- To force a specific version, land an empty commit on `main` with a `Release-As` footer
  (`git commit --allow-empty -m "chore: force release" -m "Release-As: X.Y.Z"`); the
  release PR retargets on the next run. `release-please.yml` also has a
  `workflow_dispatch` trigger for re-running after a transient failure or a Release-As
  commit without pushing anything.
