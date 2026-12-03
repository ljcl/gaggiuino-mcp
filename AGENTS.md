# Gaggiuino MCP Server

Remote MCP server for integrating a Gaggiuino espresso machine with AI tools.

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

### The vendored reference, and its errata

`docs/upstream/` exists so `client.ts` can cite a stable path with line numbers
that do not move under it. Its README states the posture: **these documents
settle *existence* questions, not *shape* questions** — they are hand-written
and disagree with themselves about types.

Two rules govern it.

- **Never edit the vendored files.** Their value is that a refresh produces a
  reviewable diff, and every citation in `client.ts` is a line reference into
  them. Corrections go in the README's **Errata** section, or in `client.ts`'s
  not-called block when what is being prevented is a bad tool rather than a
  misreading.
- **Say where a correction came from.** The errata's current entries are drawn
  from a second, independently written implementation of the same protocols
  rather than from this repo's hardware, and the README says so at the top of
  the section. That is strong evidence about behaviour and it is not a
  specification; where the two disagree, hardware wins.

The entry most likely to matter later is that `websocket.md` claims three times
(L226, L299, L358) that **every** `c_*` command is acknowledged by `d_resp`, and
the profile commands answer with a data push instead. Profile *update* and
*delete* are WebSocket-only — there is no REST verb for either — so the next
person to design a WS write path is exactly the reader that claim would mislead.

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

### The tool contract

`apps/server/src/tools.ts` holds one `defineTool(...)` entry per tool: zod input
schema, optional zod output schema, `title`, cold-model `description`,
annotations, and the handler. Nothing about a tool is declared twice.

- **Advertised schemas are generated, never hand-written.** `server.ts`'s
  `toJsonSchema` runs `z.toJSONSchema` over the same schema the dispatcher
  enforces — input schemas in `io: "input"` mode, output schemas in
  `io: "output"` mode. Do not add a literal JSON Schema to a tool.
- **`handleToolCall` is the only dispatch point.** It `safeParse`s the input
  before the handler runs, so handlers receive typed arguments and there are no
  `as string` casts. Invalid input returns an `isError` result naming the field.

  **An unknown tool name is not a result.** No tool ran, so it is the caller's
  mistake and not a tool failure, and the spec answers it with Invalid Params.
  `handleToolCall` returns it as a value (`unknownTool`), and the `tools/call`
  handler throws the SDK's typed `-32602` from it, naming the tool. A host can
  then tell a mistyped name from a tool that ran and failed.

  **An output schema violation stays a bug.** It is this server's mistake, not
  the caller's, so `-32602` would blame the wrong side. It logs `tool.error`
  with the stack and answers an `isError` result, as SDK 2.4's own `McpServer`
  does. `server.test.ts` plants a tool whose handler breaks its own schema and
  pins this.
- **Output schemas are enforced on the way out.** When a tool declares one, the
  handler's `structured` payload is `.parse()`d before it becomes
  `structuredContent`, so a handler that drifts from its schema fails loudly
  instead of shipping something the host will reject. `get_status`,
  `get_latest_shot_id`, `list_recent_shots`, `get_shot_data`, `list_profiles`,
  `get_profile_info`, `get_maintenance_status`, and `upload_profile` carry
  output schemas; the
  raw/UI/prose tools are text-only by design. `get_shot_raw_json` and
  `get_previous_shot_json` in particular must keep returning a JSON **text**
  block — the shot-graph app parses both with `readToolJson`
  (`packages/ui/src/host/toolResult.ts`) and checks the document with
  `checkShotData`, which applies `ShotDataSchema`'s rules. A field that schema
  stops requiring must stop being required in `checkShotData` too, or the
  chart refuses real shots. An error from either may carry
  `_meta["gaggiuino/retryable"]: false` (`RETRYABLE_META_KEY` in `server.ts`).
  A handler sets it with `retryable: false` on its error reply when a retry
  cannot change the answer, as `get_previous_shot_json` does for "no shot older
  than #N". The app then shows no Retry. The model does not read `_meta`, and a
  result is not part of `tools/list`, so the key moves no grant. The app
  declares the key itself. `modern.test.ts` and `toolResult.test.ts` each pin
  it to the same literal, so a rename on one side fails that side's test.
  Neither test reads the other package's source.
  `get_machine_settings` is text-only *deliberately*: which knobs a firmware
  build exposes is its own decision, and a schema modelling the known ones would
  drop the field a user asking about a new setting is asking about.
  `get_maintenance_status` looks like the same case and is not, which is the
  distinction worth keeping: `maintenance.ts` derives the *list* of services
  from whatever `last<Service>Timestamp` keys arrived, so the schema describes
  the shape of one service record rather than enumerating the two that exist
  today. A firmware that starts logging water-filter changes is carried through
  with no schema change. Enumerate the services and it becomes the settings
  case, and the schema starts dropping things.
- **The text carries what the model is told to read.** Hosts differ in which
  channel they give the model, and some forward only `content`. So a field
  that a description, a prompt or the guidance points at is printed in the
  text too, not only in `structuredContent`. `toolText.test.ts` takes each
  shot and profile tool's fields from its advertised output schema. Each field
  is in one of two tables: printed (the test finds each value in the text) or
  not printed (with the reason). A new field fails the test until it is in one
  of them. Text is not a grant key, so a change here re-keys nothing.
- **Annotations are honest, not decorative.** Every tool but three is
  `readOnlyHint: true`. `select_profile`, `upload_profile` and `delete_profile`
  carry `readOnlyHint: false`, because that flag is what a host keys an approval
  prompt on — claiming otherwise to dodge the prompt is the dishonest annotation
  the tests exist to catch. The other two flags separate the three writes from
  each other, and each distinction is load-bearing:

  - `upload_profile` is the only tool with `idempotentHint: false`.
    `POST /api/profile` mints a fresh id on every call, so a retried upload
    leaves a duplicate behind, and `idempotentHint` is what a host would key an
    automatic retry on. `destructiveHint: false` still holds for it — a create
    is additive, and REST offers no update or overwrite verb at all.
  - `delete_profile` is the only tool with `destructiveHint: true`, and the only
    one that **states no `idempotentHint` at all**. Absent is a third answer, not
    a synonym for `false`: deleting twice reaching the same end state depends on
    whether ids survive a delete, and the reference says nothing either way
    (rest-api.md L41-44 documents the endpoint with no response body and no
    status codes). Claiming `true` invites a retry that could remove a *different*
    profile; claiming `false` asserts a non-idempotence nobody has observed.
    `server.test.ts` therefore checks three states, with `IDEMPOTENCE_UNSTATED`
    beside the other sets — a tool losing the hint by accident still fails.

  `openWorldHint` is true for every tool that reaches the machine and false for
  `get_dial_in_guidance`, the only tool that reads bundled YAML and nothing
  else — `list_profiles` and `get_profile_info` read the machine's own
  inventory, so they are open-world too. `server.test.ts` names the write
  tools in a set rather than deriving them from the annotations under test, so a
  new write tool is a deliberate edit and a read tool that quietly loses
  `readOnlyHint` fails; `NON_IDEMPOTENT_TOOLS`, `IDEMPOTENCE_UNSTATED`,
  `DESTRUCTIVE_TOOLS` and `ALWAYS_PROMPT_TOOLS` sit beside it for the same
  reason. `http.test.ts` re-asserts all of it on a gated `/mcp` with a bearer
  token, since `annotations` and `_meta` are exactly what a transport is free to
  drop — and it keeps its own copies on purpose, so one edit cannot satisfy both
  files.
- **Expected failures are results, not exceptions.** `errors.ts` defines the
  three upstream failure classes (`UpstreamUnreachableError`,
  `UpstreamHttpError`, `MalformedUpstreamError`) and `describeUpstreamError`
  turns each into text the model can act on — a 404 on a shot points at
  `get_latest_shot_id` by name. Only genuine bugs are allowed to throw, with
  two exceptions where no tool ran: an unknown tool name is the SDK's `-32602`
  (above), and an authentication refusal is an HTTP status (see "OAuth, and
  why an auth refusal is not a tool result").
  The unreachable text depends on the host in `GAGGIUINO_URL`. A name that
  did not resolve (`nameNotResolved`, from the fetch error's code) says so and
  points at the URL. A `.local` name also gets the mDNS hint, because the
  distroless runner has no mDNS resolver and `.env.example` ships
  `http://gaggiuino.local`. The hint keys on the name, not on the detection,
  so a runtime that reports a failed lookup like a refused connection still
  gets it. An IP address gets the old text, unchanged. `upload_profile` and
  `delete_profile` give their own advice for an unreachable machine: the write
  may have landed. A name that did not resolve gets the text above instead,
  because no request left this server.
- **Upstream payloads are validated at the client boundary.** `client.ts`
  parses every machine response with zod. The schemas are deliberately loose
  (unknown keys preserved, only crash-critical fields required) so a firmware
  revision cannot take the server down, but an empty array or a truncated body
  fails with the offending path named instead of surfacing as
  `Cannot read properties of undefined` several modules later.

`resetClient(config?)` in `client.ts` is a labelled test seam: it drops the
cached client and applies the config to the next one, which is how tests
exercise the retry path without waiting out the real backoff. The next client
also reads `GAGGIUINO_URL` again, through the same `loadMachineUrl` check that
`index.ts` runs at startup, so a test can change the variable, reset, and reach
the new URL. Error text and `/health` name the machine through
`getMachineUrl()`, which returns the client's own `baseUrl`. No module keeps a
copy of the URL that could go stale.

### The upstream is one ESP32 on Wi-Fi

Three rules in `client.ts` follow from that, and each replaced something that
looked reasonable in isolation.

- **Immutable things are cached; live readings are not.** `cache.ts` is a
  bounded TTL+LRU store with an injected clock. Completed shots get ten
  minutes — the machine writes a shot record once and never revises it — and
  `/api/shots/latest` gets five seconds, enough to fold the burst one question
  makes without pinning a stale id. `/api/system/status` is deliberately
  uncached: every value it reports is instantaneous and its own description
  promises the caller a fresh reading. Rendering one graph used to fetch the
  same shot twice (tool summary, then the app's `get_shot_raw_json`), which a
  comparison overlay turned into four round trips for two shots that had
  already finished.
- **A cache hit must never call `recordUpstream("ok")`.** `/health` answers "is
  the machine up *now*", and remembering a shot it sent ten minutes ago is not
  evidence that it is. Getting this backwards makes the endpoint claim a
  machine is up long after it was switched off, which is the one question it
  exists to answer.
- **5xx is transient, 4xx is not.** Every HTTP status used to short-circuit the
  retry loop on the reasoning that the machine had given a definitive answer —
  true of a 404, false of the 503 a microcontroller webserver returns while it
  is busy writing a shot to flash. `isRetriableStatus` covers 5xx, 408, and 429,
  and when retries run out on an HTTP error the `UpstreamHttpError` is thrown
  rather than an `UpstreamUnreachableError`: a machine that answered 503 three
  times is reachable and faulty, which is different advice to give the user.
  501 is the one 5xx that is not retried. "Not implemented" is a definitive
  answer, and the fake machine refuses every write with it. Every write tool
  then says nothing changed and quotes the machine's reason. `upload_profile`
  and `delete_profile` do not give their may-have-landed advice for it.

There is also an **overall deadline** (`overallTimeoutMs`, 20s) on top of the
per-attempt timeout, because three attempts at 10s plus 1.5s and 3s of backoff
is ~34s — past the point most hosts abandon a tool call, so the model would get
a timeout with no message instead of "the machine may be powered off". A retry
whose backoff will not fit in the remaining budget is not made at all: skipping
the wait and retrying immediately is just hammering a machine that has already
failed.

**Right after an unreachable result, a call makes one attempt.** The machine is
off most of the day, and a model told so often calls the next tool anyway. Each
call used to pay the whole ladder again, so four tools against a closed port
took 18 s. Now, when a network failure comes within `UNREACHABLE_WINDOW_MS`
(60 s) of the last unreachable result, `perform()` stops after that attempt.
Each unreachable result starts the window again. Any HTTP answer ends it, so
5xx, 408 and 429 keep their retries, and a non-JSON 200 or an HTTP error can
never start it. Nor can a call whose headers arrived and whose body then broke
off: that is still a retried network failure, but something answered. A cache
hit does not touch it. Only a call that may retry starts the window: a write
with `maxAttempts: 1` does not, because the check after a failed write needs
its full ladder. The call still makes a real attempt and
does not answer from memory. A memo would refuse a machine the user switched on
inside the window, and `/health` would report something nobody observed.
There is deliberately no shorter timer on that one attempt. A machine that is
on but slow would time out on every call, and each timeout would start the
window again.

`perform()` is the retry loop and takes a `BodyReader`, which is what lets
`selectProfile` POST without parsing an ack whose format is a firmware
detail — parsing it would turn a successful selection into a failure.

**A 200 whose body is not JSON is an answer, not an outage.** `jsonReader` reads
the body as text and parses it itself. When that fails it throws a
`MalformedUpstreamError` with the content type and the start of the body.
`perform` does not retry it, and `/health` stays `ok`. A router page, a captive
portal, or another device on the machine's old IP address answers this way, and
it used to cost three requests and end in "the machine may be powered off".
The advice depends on the label. The machine labels every answer
`application/json`, so a body with another label, or unlabelled markup, sets
`foreign` and the text tells the user to check `GAGGIUINO_URL`. A body labelled
JSON that does not parse, or an empty unlabelled one, is the machine's own
fault and keeps the firmware text. `response.json()` cannot be used here: on an
empty body Bun returns `null` and Node throws, so the two runtimes put the same
answer in two different classes. A body that breaks off part-way still throws
from `text()`, so it stays a retried network failure.

`perform()` has no cache. `request()` is the only path that caches, and it only
sends GET. It stores the body as the machine sent it, under
`cacheKey(method, path)`, and parses every hit again with the caller's own
schema. The method in the key keeps two verbs on one path apart:
`/api/profile-select/*` already takes POST and DELETE. The re-parse means the
type of a hit comes from a schema, not from a cast. It costs about a tenth of a
millisecond for a whole shot. Each caller gets a fresh copy of every field the
schema declares. A key the schema does not declare is kept by `looseObject` as
a reference into the cached body, so every caller shares it and no caller may
change it. The settings and maintenance schemas declare no keys, so all their
sections are shared. A write's eviction names the GET key, because that is the
entry the read stored.

**Concurrent identical reads share one request.** The cache folds a read that
comes after another one. It cannot fold a read that overlaps it, and the shot
graph makes those by design: the host sends the app its tool input before the
tool's result, so the app asks for a shot while `view_shot_graph` is still
fetching it. On a device that serves one request at a time, each duplicate is a
whole round trip. So `request()` keeps an `inFlight` map by the same
`cacheKey`, and a second caller waits for the request already out. Five rules
hold:

- **Only a read with a TTL is shared.** `/api/system/status` sends a request
  per call. A caller that joined a request sent before it called could get a
  reading from before a write it had just seen finish, and `delete_profile`'s
  selected-profile guard reads status that way. Writes are never shared.
- **One request is one observation.** `perform()` runs once, so
  `recordUpstream` and the unreachable window move once, whatever the number of
  callers. A joiner adds nothing, for the same reason a cache hit adds nothing.
  A failure rejects every caller and stores nothing.
- **The request stores its own body**, not one of its callers, and only a body
  that passes the schema. Each caller still parses the body itself.
- **An entry is also the right to store, and an eviction takes it away.** See
  the next two paragraphs.
- **A caller can leave, and the request stops only when the last one has.**
  See "A read stops when its caller stops waiting" below.

**A write this server performs invalidates the cache the write invalidated.**
`createProfile` drops `/api/profiles/all` in a `finally`, not on success, and the
failure path is the reason. The TTL cannot cover this: thirty seconds is "edited
on the machine, so do not serve it too long", and a write *this* server made
starts its staleness at a moment the TTL never sees. When an upload fails
ambiguously — a 5xx, or a connection that dropped after the request left — the
tool tells the caller to check `list_profiles` before trying again, because a
second upload creates a second profile. Answering that check from a pre-upload
snapshot reports a landed write as missing and walks the caller straight into the
duplicate `maxAttempts: 1` exists to prevent. Both directions have tests, and
both fail without the eviction.

Deleting the entry is not enough on its own. A read that started before the
write can finish after it, and it would then store the list from before the
write. So `evict()` also removes the key's `inFlight` entry, and a request
stores its body only while it is still that entry. Its callers still get the
body. A read that starts after the write sends its own request and does not join
the old one. `client.test.ts` holds a read in flight across an upload and across
a delete, and both tests fail without the check.

**A read stops when its caller stops waiting.** The SDK aborts
`ctx.mcpReq.signal` when the client goes away. The `tools/call` handler links it
with the server's stop signal into one signal per call, and every read passes
that signal down: handler, client method, `request()`, `perform()`. A call
abandoned by its client used to run to the end, retries and all, and the next
call queued behind it at the machine. Five rules hold:

- **An abort is not an outage.** `perform()` checks the caller's signal first in
  its catch, and an aborted read throws `ReadAbortedError`. It is not retried,
  waits out no backoff, calls no `recordUpstream`, and does not start the
  fail-fast window. A caller that left says nothing about the machine.
- **Only reads take the signal, and the type says so.** `RequestOptions` allows
  `signal` on a GET only. A write whose request has left may already have
  changed the machine. Aborting it would only stop this server learning whether
  it did. A write method checks the signal once, before it sends anything, and
  answers a caller that has gone with the same `ReadAbortedError`. Nothing was
  sent, so nothing changed.
- **A shared read aborts only when its last caller leaves.** Each caller waits
  on its own and leaves on its own abort, and the request goes on for the rest.
  A caller with no signal never leaves. When the last caller leaves, the entry
  goes first, so a new caller starts its own request and does not join one that
  is stopping.
- **A caller that has gone gets nothing, not even a cache hit.** So
  `walkShotsBack` stops at its next probe.
- **No tool turns an abort into an answer about the machine.**
  `describeUpstreamError` returns `null` for it. The tools that fall back to the
  documentation, or refuse when the machine does not answer, throw it on. The
  dispatcher answers it and logs `outcome: "aborted"` with `abortReason`. Not
  `cancelled`: that word already means a user dismissed a confirmation form.

### Shot ids have gaps

`history.ts` owns the walk back through history, and it exists because `id - 1`
is a guess. Gaggiuino keeps a bounded history, a deleted shot leaves a hole, and
after shot #1 the arithmetic asks for shot #0. Both the app's "compare previous"
button and `list_recent_shots` go through `walkShotsBack`, which absorbs 404s as
gaps, stops at id 1, and — because every probe is a request to the machine —
spends at most `MAX_GAP_PROBES` misses before giving up. Running off the end of
retained history is the normal case and looks exactly like a run of 404s.

Anything that is *not* a 404 propagates. A partial list that quietly dropped the
shots a broken machine could not serve would be indistinguishable from a
complete one.

**An id is one path segment.** Every id the client puts into a path goes
through `idSegment` in `client.ts`, which encodes it, so `/`, `?` and `#` stay in
the segment. Shot ids used to go in as they came, so `get_shot_data` with
`../settings` asked the machine for `/api/settings`. The shot tools are
read-only, and a host runs them without a prompt. That body failed the shot
schema, so nothing leaked, but the schema was the only thing between the caller
and the MQTT password and service tokens in it. Encoding leaves `.` as it is,
and a URL resolves `.` and `..` segments. So `idSegment` also refuses `.`, `..`,
an empty id, and a string it cannot encode. A shot id of `latest` is refused
too: it is one segment, but `/api/shots/latest` is the latest-id pointer, not a
shot. It refuses before any request, with an `UnusableIdError`, which
`describeUpstreamError` turns into a result. Profile
ids go through it too, although they come from the machine's own list: a `..`
there would send a DELETE to `/api/`. `shotIdFromPath` decodes the id, so a 404
names it as the caller sent it. Ids stay opaque: nothing checks for a number.

### An event is a measurement, and its threshold is measured too

`packages/shot-graph/src/collapse.ts` (`@gaggiuino/shot-graph/collapse`) fills
the `events` array `get_shot_data` has always advertised and always returned
empty. It detects one thing so far — pressure falling faster than the profile
asked for — and everything about how it is written follows from two rules. The
chart imports the same module and shades each event as a band (see "The
collapse bands").

**Report what was measured, never what it means.** An event reads
`pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar`. It
does not say "channeling". The model calling this tool has
`get_dial_in_guidance` in context and is the thing qualified to draw that
conclusion; a threshold in a server is not, and a diagnostic that names a cause
it cannot know is one the user stops believing the first time it is wrong.

**The threshold is derived from real curves, not inherited.** The idea comes
from `mxkissnr/gaggiuino-local-profiler`, which flags a drop of more than 1.5
bar between two *adjacent* samples. That number is not portable: it has no
window, so its sensitivity moves with the sample interval, and upstream feeds
the same constant both ~10 Hz recorded shots and 1 Hz live-accumulated ones. On
this machine's ~0.15 s cadence it works out at ~10 bar/s — about twice what the
pump does when a shot *ends*, so it would essentially never fire. The shipped
rule is **2.5 bar/s sustained over at least 0.5 s**, which is ~3× the worst
target-steady fall measured across three real captures on two profiles
(0.67, 0.83 and 0.86 bar/s). The minimum window is doing as much work as the
rate: a single noisy sample pair on a Zer0 plateau reaches 2.58 bar/s on its
own, and half a second is at least three samples at this cadence.

Four gates decide whether a window counts, and **each was added because a
real capture failed without it**:

- `targetPressure` must be **commanded** at both ends. It is `0` where the
  profile sets no pressure at all, which is how Londinium spends its soak, from
  4.9 s to 14.7 s. Reading `0` as "a steady target of zero" would send the
  4.0 bar/s release at the start of the soak to the rate test as a fall against
  a held target. The end-below-target gate refuses it too today, because
  pressure never reads below zero.
- The target must not have **moved**. Zer0 steps its target 6 bar → 2.5 mid-shot
  and the pressure obediently follows.
- The fall must **begin** from a pressure that was tracking its target, which is
  what rejects the tail of that step: the decay takes ~2.5 s, runs at 2.2 bar/s
  — only 12% under the threshold — and can undershoot the new target on the way.
- The fall must **end** below the target.

They overlap deliberately, and the docblock says which regime each one is the
only defence for, because three of the four survive being deleted individually
against the current suite.

The series' **final sample is never a window end**. A shot finishing dumps
pressure at 5.8 bar/s, twice the threshold; that is the stop condition being
met, not the puck failing.

Overlapping windows **merge into one event**. A fall lasting a second trips
every window along the way, and a model handed nine events describes nine
problems.

**The windows detect the event. The samples measure it.** A window's edges sit
half a second apart wherever the samples fall. The first window starts on the
plateau before a sudden fall, or part way down a fall that builds up slowly.
The last one ends on the floor after it. A window's own drop covers only half
a second of the fall. The event used to report those numbers, and they were
wrong in two ways. A 5.0 bar fall read as 2.0 bar, the largest drop in any one
window. A fall from 11.1 s to 11.8 s read as 10.9 s to 12.0 s. So
`measureFall` reads the samples instead. The fall ends at the lowest reading,
the first one if several tie. It begins at the highest reading before that
which still tracked its target, the last one if several tie. That is the same
tracking test the detector puts on a window's start, so an event never begins
at a reading the detector would refuse. Detection did not change: the same
windows fire, and only the reported numbers moved.

The samples run from `fallOnset` to the merged window's end. `fallOnset`
walks back from the first window's start while each earlier reading is higher
than the one after it, which finds where a slow fall left the plateau. It stops
at a flat step, at a reading that did not track its target, at a target that
moved, and at the previous event's window, so two events never share a sample.
The walk has no lower limit on rate. A slow decline that runs into the fall
joins the event, pressure settling onto its target from above included, and
the event's time includes it. A floor on the step rate would also cut off the
slow start of a fall that builds up, which is what the walk is for.
Nothing after the merged window's end counts, so the release as the shot ends
is never part of an event. `collapse.test.ts` has a case for each limit, and each
case fails without its limit.

**Four tools print the events, and all four read them off the phase
breakdown.** `get_shot_data` and `view_shot_graph` list each event under its
phase. `get_latest_shot_id` and `list_recent_shots` print the same sentence
with its phase, through `shotEvents` in `analysis.ts`. `get_latest_shot_id`
says it is the only call needed for "how was my last shot", so a collapse has
to reach its answer. No tool runs the detector outside the breakdown. So a
profile that names no phases reports no events on any tool, and no tool sends
the model to a breakdown that cannot show the event it named. The chart follows
the same rule and draws no band for such a profile. The events are in the text
only. A structured `events` field would change the output schema of
`get_latest_shot_id` and `list_recent_shots` and re-key their permission
grants.

`SCALE_BY_10` and `normalizeValue` live in `@gaggiuino/shot-graph/scaling`,
which the chart imports too (see "Data Format").

`pairedSamples` lives in `@gaggiuino/shot-graph/pairing`, beside the detector,
because the detector needs it and the chart runs the detector too. It pairs a
measured series with its target series. This detector and the deviation metrics
below both read a shot through it, so the two cannot disagree about what a
sample is. An instant is a sample only when its time, reading and target all
exist. A target of `0` or less comes back as `null`. Each sample keeps its wire
`index`, so a caller that filters the list can still find the phase that holds
it. Before the extraction the deviation loop did not require a time. It counted
readings past the end of a short `timeInShot` series. Now it does not, which is
the rule the detector always used. A record with no `timeInShot` at all gives no
samples, so both deviations are `null`. Their descriptions read `null` as "no
target commanded" and do not name this case. They are a grant key and were left
alone, and every capture carries the series.

**There is deliberately no flow-based event**, and
`docs/plans/2026-08-08-flow-based-extraction-events.md` records why so the
question does not get re-asked from scratch. The short version is that the pump
hides it: in a pressure-targeted phase the machine answers falling puck
resistance by pushing more flow, so resistance only becomes visible once the
pump stops being able to compensate — and that is a pressure deviation, which
the collapse detector already reports. Measured against the same captures, a
`pressure / pumpFlow` resistance proxy falls 42%/s on a *good* shot and does not
agree in direction between two consecutive good ones, so there is no room to put
a threshold anywhere.

### A spread is not an accuracy

`tempStability` answers "did the boiler wobble" and nothing else, so a shot held
rock steady three degrees cold reads as `stable`. `tempDeviationC` and
`pressureDeviationBar` answer the question a dial-in conversation actually asks
— **did the machine hit what the profile asked for** — as a mean absolute
deviation from the machine's own target series. Both are `null` when no target
was commanded, never `0`: "asked for nothing" and "was perfect" are different
answers.

Two rules carried over from `collapse.ts`, for the same reasons:

- **A target of `0` means the profile sets no target there**, not that it
  asked for zero. Londinium's soak is there — 4.9 s to 14.7 s, 65 of its 191
  samples — and averaging them in reports a shot as off target for doing
  exactly what it was told.
- **The bands are the machine's, not a person's.** Upstream's equivalent falls
  back to a generic 90–96 °C window when a shot has no target. That fallback is
  deliberately *not* carried over: it encodes one person's taste as a machine
  reading, and this server reports measurements and lets
  `get_dial_in_guidance` supply the opinion.

**`pressureDeviationBar` counts only PRESSURE phases.** A phase drives one
quantity and limits the other. A FLOW phase still sends a `targetPressure`, and
that value is its pressure limit. Londinium's fill has a 4 bar limit, and
pressure climbs under it from 0.3 to 3.8 bar. Counted as a target, the fill was
70–74% of the old answer: 0.99 and 1.12 bar on the two captures, for a machine
that held its PRESSURE phase to 0.34 and 0.46. `pressureDrivenSamples` finds
each sample's phase from `phaseStartIndexes`, the same segmentation the phase
breakdown and the chart use, and keeps the sample only in a `PRESSURE` phase.
The `> 0` rule still applies, because the segmentation puts the soak inside the
PRESSURE phase.

- **A profile that names no phases gets `null`.** There is no type to read, so
  no sample can be shown to be pressure-driven. A number that might include a
  fill's limit would be repeated as fact. The phase breakdown already reports
  "not available" for such a shot. The text says "no PRESSURE phase with a
  target was found", not that none set a target: `get_latest_shot_id` prints
  that line without the breakdown, and the server cannot tell.
- **The metric inherits the segmentation's labels, mistakes included.** A
  boundary in the wrong place, such as after a phase the machine skipped
  (#267), moves samples between phases. That changes this number in all three
  tools, not only the breakdown, so a fix there must check this metric too.
- **The description did not change, and it still holds.** A limit is not a
  commanded target, and an all-FLOW profile reports `null`, as the description
  says. The schema and `tool-contract.json` did not move, so no grant was lost.
- **A `flowDeviationMlS` over FLOW phases is a separate decision.** It is the
  obvious pair, and a new field re-keys three grants.

Deliberately a plain mean over every commanded sample, transitions included. A
ramp is part of what the profile asks for, and a reading that lags it did not
hit the target. Excluding half a second either side of each target step was
measured on both captures. Over every commanded sample, it moved the answer from
0.99 to 0.88 bar and from 1.12 to 0.98, which was too little to justify the
extra rule. Over the PRESSURE-phase samples alone, with a step taken as more
than 1 bar, it moves 0.34 to 0.11 and 0.46 to 0.18. Most of the number is now
the lag on the ramp up out of the soak. The rule was rejected on the first
measurement, and the second has not been used to reopen it.

**`OutcomeMetricsSchema` is a permission-grant surface.** It is the advertised
output of three tools — `get_shot_data`, `get_latest_shot_id` and
`list_recent_shots` — so any field added to it re-keys all three grants. The
deviation fields are numeric rather than prose knowing that cost:
`list_recent_shots` returns an array of these records, and a trend across shots
is only readable if the values are numbers.

`ShotDatapointsSchema` includes `targetTemperature`: real machines send it —
verified on the firmware serving shot #347 — and `SCALE_BY_10` lists it, so the
parsed type carries the field the normalizer already knows about.

### First drip is the last time the scale rose

`timeToFirstDripSec` and the chart's "First drip" marker come from one function,
`findFirstDrip` in `@gaggiuino/shot-graph/firstDrip`. The model reads both, and
the chart's time reaches it through the model context. Two rules gave it two
answers for one shot: on the tare shape of shot #362 the server said 10.6 s and
the chart said 0.3 s.

The drip is the start of the final run of readings above 0.5 g, which is the
last upward crossing. The rule handles two shapes the scale produces:

- **A tare that has not settled.** A run that starts at the first reading has
  no upward crossing. So a scale that never reads 0.5 g or less reports `null`.
- **A blip during the fill.** `londiniumShot33` reads 0.6 g at 2.5 s, during
  the 0.5 bar fill, and 0 g at 2.8 s. The rise that stays crosses at 6.7 s.
  Coffee in the cup does not leave it, so a run that a later run replaces was
  not coffee. A final run is still dated when it ends, so a cup lifted before
  the recording stops keeps its drip.

The cost: the rule has no hysteresis, so anything that takes the reading to
0.5 g or less and back moves the drip late, to the last rise. A scale that drops
out mid-shot does it, so does a cup lifted and put back, and so does 0.1 g of
reading noise while a slow rise passes 0.5 g. No capture shows one at the
threshold, but both captures dip by 0.1 g higher up the rise. Weight alone also
cannot catch every false start. `londiniumShot32` steps to 5.0 g at 0.8 s, at
0.4 bar, and stays near 6 g, so its drip stays at 0.8 s.

"First drip agrees with the chart" in `analysis.test.ts` runs both sides over
the two captures and both tare shapes, and fails when either side stops calling
the shared function. The `timeToFirstDripSec` description still says the
scale "first read above 0.5 g". It is a grant key for three tools, so the
rewording waits for a release that re-keys them on purpose. `prompts.yaml` says
the rule as it runs: the weight "last rose above 0.5g". That edit moved the
skill digest, in a release that moved it already.

### The machine owns what exists; the YAML owns what it means

`profileCatalog.ts` joins `/api/profiles/all` to `data/profiles.yaml` on the
profile's name. Without the join, `list_profiles` would serve curated
documentation as if it were the machine's inventory: a profile the user built
would never appear, one they deleted still would, and dial-in advice could
recommend switching to something that is not there.

Three cases, and the widened `ProfileOutput` schema exists for the second:

- **On the machine, documented** — everything filled in.
- **On the machine, undocumented** — real and selectable, every documentation
  field `null`. A schema that still required `description`/`type`/`targetRatio`
  would force the merge to drop exactly the profiles the user cares most about.
- **Documented, not on the machine** — listed last with `onMachine: false`, so
  nothing recommends loading it without saying so first.

When the machine cannot be reached the catalog degrades to the documentation and
sets `source: "documentation"`, with `note` carrying the *upstream's own*
diagnostic rather than a generic "unavailable". `onMachine` is then `null`, not
`false` — this server did not check, and saying it did would be the same class of
lie the split exists to fix.

**One entry the server cannot read does not hide the rest.** `client.ts` parses
each entry of `/api/profiles/all` on its own. An entry that fails
`MachineProfileSchema` goes into `unreadable`, with its position and its name
when it has a string one, and the other entries are still read. Before this,
one odd entry made `list_profiles` fall back to the documentation and blocked
every upload. The list still fails when it has entries and none parses. An
empty list is accepted, as before. Three rules follow, and each closes a gap
that leaving an entry out opens:

- **`note` names what was left out.** `source` stays `"machine"`, and the
  reason for each entry goes to the log as `unreadableProfiles`, on
  `get_profile_info`'s answer too. No output schema moved, so no grant was
  lost. A profile with no id is addressed as `profile-N`, where N counts the
  left-out entries as well, so it is the same N as the note's `entry N`.
- **A documented profile the left-out entries could be gets `onMachine:
  null`.** An entry with no readable name could be any profile, so calling a
  documented one absent would be the false claim the split exists to stop.
  `get_profile_info` warns when such an entry could be a second copy of the
  profile it found. That makes the advertised `onMachine` description
  incomplete: it says `null` means the machine could not be reached, and on a
  `source: "machine"` answer it also means this server could not tell. The
  `note` says which. The description is a grant key, so the fix waits for the
  next deliberate contract change.
- **The writes fail closed.** An entry this server cannot read could be the
  profile a write names, or a second profile with its name, and the lookup
  that refuses two copies cannot see it. `select_profile` and
  `delete_profile` refuse in `resolveProfile`, before the name, selected-profile
  and form gates and on every round, and an exact `machineProfileId` is refused
  too: the user may mean the copy this server cannot see. `upload_profile`'s
  taken-name check refuses for the same reason. The refusal is broad on
  purpose, and its text says so: every change waits while any entry is
  unreadable, even one whose readable name differs from the target. Before
  this, all three failed anyway, because the list did not parse. Reads answer
  from what they could read.

### Deleting is four gates, and each stops a different mistake

`delete_profile` is the only tool here that destroys anything, and the endpoint
behind it — `DELETE /api/profile-select/{id}` — differs from the *selector* by
HTTP verb alone (`client.ts`'s not-called list still carries the entry, as a
deliberate-call record). What makes it shippable is that reaching
it is deliberate at four independent points, and no two of them fail together:

- **The scope gate**, inherited rather than written: `PROTECTED_TOOLS` derives
  from `readOnlyHint !== true`, so the tool joined the `espresso:write` set
  with no gating code. This is the gate that keeps *strangers* out, and it is
  the one that does nothing about the model — the owner has to grant
  `espresso:write` for `upload_profile` to work at all.
- **An exact-name echo.** `confirm_name` must equal the profile's name under a
  strict `===`. Deliberately *not* run through `findCatalogEntry`, which trims
  and lowercases and matches id-or-name — routing the confirmation through it
  would let `zer0` confirm `Zer0` and the check would be theatre. Both the
  machine's spelling and the documented one are accepted, because for a
  documented profile `entry.name` is the YAML's and the machine's may differ in
  case; `CatalogEntry.machineName` exists to carry the second, on the interface
  only, so `ProfileOutput`'s `z.object` strips it and no grant moves.

  **This gate says nothing about duplicates, and the lookup has to.** The
  machine does not enforce unique names and the documentation join is on the
  name, so two machine profiles called "Zer0" are two rows sharing the id
  `zer0` *and* the name `Zer0` — the id gate and this gate then pass together
  for either copy. `findCatalogEntry` therefore returns a `CatalogLookup` with
  `ambiguous` as a first-class answer rather than the first match, and
  `resolveOne` in `tools.ts` refuses it — naming each candidate's
  `machineProfileId` and sending nothing — before this gate runs. On a host
  with form elicitation, `resolveProfile` asks the user which copy instead (see
  "On a host with forms" below); without one, the refusal is unchanged. An exact
  `machineProfileId` match wins over every other match: it is the one key the
  machine keeps unique, so it is how a caller steps out of the ambiguity, and a
  user-made profile *named* "25" must not shadow it. `select_profile` and
  `get_profile_info` refuse the same way; the read refuses rather than
  answering with the first copy plus a note, because its `definition` is where
  an edit starts and the wrong base is the harm. The one exception is a copy it
  cannot see: when an entry it could not read may share the name, it answers
  with the copy it can read and a note. That is safe because the edit cannot be
  uploaded: `upload_profile` refuses while the list holds that entry.
  `upload_profile` closes the other end: it refuses a name the machine already
  holds (the cached list, which `createProfile` evicts after every attempt,
  reads in flight included, and failing closed when the list cannot be read),
  which also turns a blind retry after an ambiguous
  upload failure into a refusal instead of a second copy. The lookup sees only
  the entries it can read, so all three writes refuse while the list holds one
  it cannot (see "One entry the server cannot read does not hide the rest").
- **A refusal to delete the selected profile**, read live from
  `/api/system/status`'s `profileId` — undocumented upstream, but captured off
  real hardware and already arriving through the loose client schema. That
  endpoint is deliberately uncached, so the guard is never answered from a
  snapshot. It **fails closed**: an unreadable status refuses the delete.
  An *absent* `profileId` does not, and the asymmetry is the point — a failed
  read is transient, while a firmware that never reports the field would refuse
  forever, making the tool useless rather than safer.
- **`requiresUserInteraction`**, so no stored allow rule can spend the other
  three silently.

`websocket.md` L247 says `c_del_prof` is "rejected if it's the active one" —
corroboration that the firmware treats this as a hazard, and **not** authority
for the REST verb, which documents no refusal and no error codes at all. The
server declines rather than discovering the machine's behaviour in production.

**`maxAttempts: 1`, and the reason is worse than `createProfile`'s.** The
reference says nothing about whether ids are reused or renumbered after a
delete, so a retried DELETE whose first attempt landed could remove a
*different* profile. An upload's worst case is a duplicate the user deletes;
this one's is silent loss they cannot attribute. `selectProfile`'s docblock
pre-registered the obligation — "a future write that is not idempotent must not
inherit this loop without saying so" — and this is that write.

The eviction in `finally` drops **two** keys, `/api/profiles/all` and
`/api/profile/{id}`. The reason for the second is id reuse. `get_profile_info`
reads the list first, so it cannot reach the definition of a profile the list no
longer holds. But the machine may give the deleted id to a new profile inside
the 30 s cache lifetime. Without the second eviction, `get_profile_info` would
then serve the deleted profile's definition under the new profile's name, and
that definition is what `upload_profile` takes as input. `tools.test.ts` pins
each key with its own test: an ambiguous delete failure followed by
`list_profiles`, and a new profile that takes the deleted id. `createProfile`
drops the second key too, but only when the machine's answer names the new id.
A create finds a definition cached under its id only when the machine reused
the id of a profile deleted on its own screen.

`describeDeleteFailure` exists because `errors.ts`'s `profileIdFromPath` matches
this path **regardless of method**, so the generic 404 branch names
`select_profile` — advice for the wrong verb, and wrong about what happened. A
404 on a delete is genuinely ambiguous between "already gone" and "this firmware
has no delete endpoint", and the text says both rather than picking.

### On a host with forms, the user types the name

The exact-name echo is typed by the model: it reads the name from
`list_profiles` and copies it back, which stops an off-by-one id and shows
nothing about what a person chose. The approval prompt shows the arguments, and
`profile_id: 25` is easy to approve unread. So when the client declares form
elicitation, `delete_profile` adds one step after every gate above: it answers
round 1 with an `InputRequiredResult` (2026-07-28 multi-round-trip) whose form
asks the user to type the profile's name, and deletes only on the retried call
whose answer matches. `confirmation.ts` owns the round trip; `confirmDeletion`
in `tools.ts` is the step. Five things are load-bearing:

- **Round 2 runs every gate again.** The handler runs from the top on the
  retried call, and the form step comes after the scope gate, the lookup, the
  name echo and the live selected-profile read. A profile selected while the
  form was open is refused on round 2 against the machine as it is then.
- **The state is signed, and the SDK checks it before any handler runs.**
  `createRequestStateCodec` (HMAC, ten-minute TTL, bound to the method) mints it,
  and `ServerOptions.requestState.verify` refuses a forged or expired one with
  the SDK's frozen `-32602`. The payload names the tool and the
  `machineProfileId`, and `confirmDeletion` compares both with the call it is
  serving, so a genuine state minted for one profile cannot be spent on another.
  An answer that arrives with no state at all lands on round 1 again: an answer
  counts only as a reply to a question this server asked.
- **The key is random per process.** One process serves every round, so nothing
  has to be configured or shared, and nothing depends on `MCP_OAUTH_SECRET`
  (#279 may remove it). A restart drops every pending form, which is the right
  failure for an irreversible action.
- **This stops the model, not a stranger.** A client holding a write token can
  invent an answer as easily as it can leave the capability out. The scope gate
  is still what keeps strangers out. That is why the state is not bound to the
  token's principal: a binding would add no protection a token holder could not
  walk around.
- **A host without forms keeps the old single call, byte for byte.** That covers
  a client that declares no `elicitation`, and one that declares `url` mode
  only (the server must not send a mode the client did not declare). No tool's
  input schema, description or annotations changed, so `tool-contract.json` did
  not move and no grant was lost: `confirm_name` stays, because it is the gate
  on those hosts.

Matching trims surrounding whitespace and nothing else, so `zer0` does not
confirm `Zer0`. A decline or a dismissal is the user's answer, not a tool
failure, so it is not an `isError`. Its text tells the model not to try again on
its own. The `tool.call` record says `input_required` for the form and
`declined`, `cancelled`, `confirmation_mismatch` or `confirmation_missing` for the
answer, via a reply's `logOutcome`, because ok/error would mislabel all five.

**The same round trip picks between same-named copies.** When a lookup is
ambiguous and the host has forms, `select_profile`, `get_profile_info` and
`delete_profile` ask the user which copy they mean — one single-select option
per `machineProfileId` — instead of refusing and leaving the model to describe
copies by an id the user cannot see on the machine's screen. `resolveProfile`
in `tools.ts` is the step, and four things about it are load-bearing:

- **The signed state is a second kind.** `confirmation.ts`'s state is a
  discriminated union: `confirm` (the typed name, one profile id) and `pick`
  (the tool, the query, and the candidate ids it offered). An answer outside the
  signed candidates is refused, even when it names a real profile, and a pick
  minted for one tool never answers another tool's question.
- **The pick is re-checked against the machine.** The chosen id is looked up
  again, so a copy deleted while the form was open is refused rather than
  replaced by whichever copy is left.
- **A delete takes three rounds, and the third resolves from the `confirm`
  state.** The client repeats the original arguments on every round, so
  `profile_id: "zer0"` is still ambiguous when the typed-name answer arrives.
  The signed `confirm` state names the copy the user picked a round earlier,
  and `confirmDeletion` checks the same id again. A pick never leads straight to
  the DELETE: it leads to the typed-name form.
- **Only copies are offered.** A candidate with no `machineProfileId` is
  documentation with nothing to pick, so a lookup that includes one keeps the
  plain refusal.

A declined or dismissed pick is an `isError` refusal, not a plain answer,
unlike the typed-name form: `get_profile_info` has an output schema, so a reply
without `structuredContent` must be an error there, and the three tools answer
the same way. The `tool.call` record names `declined`, `cancelled`,
`choice_missing`, `choice_invalid` or `choice_gone`.

### The machine is also the authority on what a profile *does*

`GET /api/profile/{id}` serves a profile's full definition — phases, targets,
stop conditions, recipe — and `get_profile_info` reads it into `definition`
(`profileDefinition.ts`). That is what makes "on the machine, undocumented"
a real answer rather than a row of nulls: a profile the user built themselves
describes itself.

Four things about it are load-bearing.

- **The definition is echoed, not translated.** Same key names, same units,
  milliseconds and all, and upstream's `switchToManuaFlowCtrl` misspelling
  preserved. The reference says the `POST /api/profile` body is *"Same shape as
  the `GET /api/profile/*` response"*, so **this field is `upload_profile`'s
  input** — "take the profile that works, soften the preinfusion, upload it" is
  the actual workflow, and this is the only place a model can get a profile that
  works. A normalized dialect (`timeSec`, `waterTemperatureC`) reads better and
  means a model copies `rampSec: 5` back into `time` and uploads a
  five-millisecond ramp, which the machine accepts — the reference fills
  malformed fields with zero-value defaults rather than rejecting them. All the
  humanising happens in `formatProfileDefinition`, in the prose.

  **So `upload_profile` accepts the definition's own `null`s.** `shapeDefinition`
  reports a missing `recipe` or `globalStopConditions` as an explicit `null`,
  and the upload schema used to declare both `.optional()` — which accepts
  absent and refuses `null`, so the documented get → edit → upload path failed
  for every profile without those sections. Both are `.nullish()` now, and
  `withoutNullSections` drops a `null` before the request, because the
  reference documents neither field as nullable and absent is the form it reads
  as "none". This was chosen over making `definition` omit the field instead:
  either one re-keys a grant, since the output schema requires all five
  top-level fields, and re-keying a write tool that prompts anyway costs less
  than re-keying a read the user has likely set to "always allow". The
  round-trip test in `tools.test.ts` starts from `shapeDefinition`, not the raw
  fixture, which is what the older one missed.
- **The output schema is loose for the same reason the client boundary is.** A
  strict `z.object` emits `additionalProperties: false`, so a phase field a
  future firmware adds would be dropped from `definition` — and a model that
  edited and re-uploaded that definition would silently delete it from the
  user's machine. Same failure `get_machine_settings` is text-only to avoid.
- **`list_profiles` deliberately does not fetch definitions.** N profiles would
  be N sequential round trips to a device that serves one request at a time.
  `tools.test.ts` asserts zero requests to `/api/profile/:id` from that tool.
- **A 404 there is ambiguous** between firmware that predates the endpoint and a
  profile deleted since the list was read — the machine does not distinguish
  them. So it is handled in `profileDefinition.ts`, naming both causes, rather
  than falling through to `describeUpstreamError`'s bare-404 text, which asserts
  the firmware explanation as fact. `errors.ts` gains no per-endpoint branch.

`definition` lives on `ProfileDetailOutput`, an extension of `ProfileOutput`
rather than a widening of it: `list_profiles` shares that schema, and widening
in place would re-key two host permission grants instead of one.

### The advertised surface is a permission-grant key

A host stores "always allow" against a tool's advertised identity, not against
the connector as a whole. So anything that changes what `tools/list` says can
silently drop the grant and put the user back on a permission prompt for every
call — the failure mode where Claude on iOS keeps asking despite the connector
being set to allow. On a server that redeploys often, this is the mechanism most
likely to make a self-hosted connector worse behaved than a directory one.

The churn worth guarding is rarely deliberate. Nobody renames a tool by
accident, but the advertised JSON Schema is **generated** — `z.toJSONSchema` over
the same zod schemas the dispatcher enforces — so a routine `zod` or
`@modelcontextprotocol/server` bump can reshape every input schema in the
server without a line of this repo's code changing.

`apps/server/src/tool-contract.json` is that surface, committed;
`toolContract.ts` normalizes it (keys sorted, so a cosmetic reordering does not
fail) and `server.test.ts` compares the live list against it. Regenerate with
`bun run generate-tool-contract` — deliberately. **The diff is the list of grants
every existing installation is about to lose**, so review it as a breaking change
and land it with a release the user can re-grant against. `pr-title.yml` enforces
that: a PR that changes or removes an existing tool's entry fails the required
`pr-title` check, naming the tools, until its title carries `!` or its body a
`BREAKING CHANGE:` line. #222 is why it is a check and not a convention — a zod
bump regenerated eight output schemas and squashed as `fix(deps)`, so the grants
went with a patch release whose CHANGELOG said nothing about them. Adding a tool
passes: it has no grant to lose. It is excluded from
Biome (like `*.schema.json`) so the file stays byte-for-byte what the generator
writes.

Three more invariants are asserted separately, because a regenerated contract
would otherwise absorb them silently:

- **Only `delete_profile` sets `_meta["anthropic/requiresUserInteraction"]`.**
  That flag falls through to the permission prompt in every mode, the host offers
  no "don't ask again", and an existing allow rule does not skip it — every
  property that makes it a pure cost for a read tool is the point for a delete
  that cannot be undone, which is why the prohibition holds for every tool but
  this one. `ALWAYS_PROMPT_TOOLS` is written out as a named set rather than
  derived from `destructiveHint`, because a tool picking the flag up
  silently is the regression worth catching. `http.test.ts` re-asserts it over
  the transport — `_meta` is as droppable as `annotations`, and this flag is the
  only thing keeping a stored allow rule from letting a delete through
  unprompted.
- **No capability claims `listChanged`** (or `resources.subscribe`). Every list
  this server serves is a module-level constant. `listChanged` is a promise to
  tell the host to re-fetch, and a re-fetch is what re-keys the cached tools a
  grant is stored against.
- **Annotations survive the real transport.** `server.test.ts` reads them
  through `mcpTestClient.ts`, which posts real requests to `createFetchHandler`
  on an open `/mcp`. `http.test.ts` reads them again from a raw `tools/list` on
  a gated `/mcp`, with a bearer token. Both cross the SDK's `createMcpHandler`,
  because `annotations` and `_meta` are exactly the fields a transport or SDK
  version is free to drop, and a tool arriving without `readOnlyHint` is read as
  write/destructive and prompts on every call.

Everything else behind that symptom lives on the host: per-tool (not just
per-connector) approval settings, in-chat connector toggling, and an open
persistence bug in Claude's connector layer. This server can only make sure it
is not the cause.

### Answer every method the advertised capabilities imply

`createServer()` declares `tools`, `prompts`, and `resources`, and a host
enumerating the server calls **everything** those capabilities cover — including
`resources/templates/list`, which the spec's own resource message-flow puts
directly after `resources/list`. A server that omits that handler falls
through to the SDK default and answers `-32601 Method not found`; a host that
treats a JSON-RPC error mid-discovery as a failed discovery abandons the whole
pass, tools included. That is what makes "Refresh tools list" fail in the Claude
connector settings while the already-cached tools keep working.

The rule generalises: adding a capability to `createServer()` means registering
every request handler that capability implies, not only the ones this server has
data for. An empty list is a valid answer; `-32601` is not.

## MCP Prompts

| Prompt                  | Arguments (required in bold)              | Purpose                                            |
| ----------------------- | ----------------------------------------- | -------------------------------------------------- |
| `espresso_shot_analyst` | —                                         | The dial-in guidance as a system prompt            |
| `dial_in_new_bag`       | **bean**, roast_level, dose_g, target     | First shots on a coffee: profile, then one variable |
| `diagnose_last_shot`    | **taste**, changed                        | Read the shot just pulled against how it tasted    |
| `choose_profile`        | **roast_level**, drink, notes             | Pick a profile the machine actually holds          |

`prompts.ts` mirrors the tool contract: one `definePrompt(...)` per prompt, and
`tryRenderPrompt` is the only place a prompt is rendered — it `safeParse`s the
arguments before the render function runs, so a render function receives typed
values and never re-checks presence. Five things follow from that shape.

- **The advertised `arguments` array is generated, never hand-written.**
  `promptArguments` runs the same `z.toJSONSchema` path the tool schemas use over
  the schema `tryRenderPrompt` enforces, so a name, description, or required flag
  cannot drift from what is actually accepted. Every schema is a **string**
  schema, because strings are all the protocol carries; `prompts.test.ts` asserts
  that, since a number-accepting schema would advertise a shape no host can send.
- **A prompt has no `isError` channel.** A tool answers a bad call with a result
  the model can read; `prompts/get` has only the JSON-RPC error, which is also
  what a host needs in order to put the missing field back in front of the user.
  `tryRenderPrompt` returns the refusal as a value (`{ invalid }`), and the
  one `prompts/get` handler turns it into the SDK's typed Invalid
  Params error — never reading text off a caught exception, so a render
  function that throws is a genuine bug and propagates. The offending fields
  render through `formatFieldIssues` in `errors.ts` — the same helper the
  tool dispatcher uses, different closing advice, because "check the input
  schema" is advice for a model and not for a person filling in a form.
- **Blank and absent are the same argument.** Hosts render prompt arguments as
  form fields and an untouched field arrives as `""`, so a required argument
  trims to `.min(1)` and an optional one transforms `""` back to `undefined`.
  An optional argument the user skipped then renders its *fallback instruction*
  rather than vanishing ("Dose: not stated — use the recommended dose for the
  profile you pick"), because a dropped line leaves the model free to invent a
  number a tool could have told it.
- **Required arguments are advertised first.** Claude Code binds prompt
  arguments positionally — `/choose_profile light` gives `light` to the first
  argument advertised — and the schema's key order cannot carry that, because
  Biome keeps object keys sorted. That put `roast_level` behind `drink` and
  `notes` and failed the obvious invocation with "roast_level: missing".
  `promptArguments` sorts required-first (stably, so schema order holds within
  each group), and `server.test.ts` asserts the exact order rather than a
  sorted copy. `prompts/list` is not a grant key, so the order moves nothing.
- **The workflow plans live in code, not `prompts.yaml`.** What they contain is a
  numbered plan naming *this server's own tools*, so a local override could point
  a step at a tool that does not exist — `prompts.test.ts` checks every backticked
  name in a plan against `TOOLS_BY_NAME` for exactly that reason, and skips
  `espresso_shot_analyst` because its text is user-editable. The part a user
  genuinely wants to tune is already `user_context` in the YAML, and every plan
  picks it up by calling `get_dial_in_guidance` in step 1 instead of restating it.

### One template, three surfaces

`guidance.ts` renders the dial-in guidance, and `get_dial_in_guidance`, the
`espresso_shot_analyst` prompt and the `espresso-dial-in` skill all take their
text from it. One renderer is the point: interpolating the same template
independently in two files means a placeholder added to `prompts.yaml` gets
substituted on one surface and left raw on the other. `server.test.ts` asserts
the tool and the prompt are byte-identical, and `skills.test.ts` asserts every
section of the rendering lands in exactly one skill file.

**The values go in verbatim.** `user_context` and the profile list are user
text, and a replacement *string* expands `$&`, `` $` ``, `$'` and `$$`. So the
renderer uses a replacer function, in one pass over the template: a second
pass would scan the text the first one put in, and a `user_context` that
quotes `{profiles_text}` would receive the profile list. `guidance.test.ts`
pins both. The renderer also fills in every occurrence of a placeholder, where
the old string replace filled in only the first. The bundled template names
each placeholder once, and text without those sequences renders as it always
did, so the fix moved no skill digest. A `prompts.local.yaml` template that
repeats a placeholder renders differently now.

The tool and the prompt exist on purpose and neither is redundant: a **prompt**
is user-invoked, so a model that decides mid-conversation it needs the guidance
cannot reach one — that is what the tool is for. The tool therefore keeps
returning the whole document rather than a pointer to the prompt, and the ~29 KB
is the price of the expertise it was asked for.

### The skill is the same text, loaded in pieces

`skills.ts` publishes the guidance through the Skills over MCP extension
(`io.modelcontextprotocol/skills`, SDK 2.4.0+). The host loads a skill only when
the task needs it and reads its supporting files one at a time, which the tool
cannot do. It cuts the rendering at its `## ` headings. The sections named in
`REFERENCE_SECTIONS` become `references/*.md` files, verbatim, and the rest stay
in `SKILL.md` in their original order, with an index that says when to read each
reference. `SKILL.md` is ~10 KB of the ~29 KB. Five things are load-bearing:

- **A section the table does not name stays in `SKILL.md`.** That table is keyed
  by heading text, the only handle the template gives a section. So a
  `prompts.local.yaml` override that adds or renames a section changes where it
  lands, never whether it lands. The user's `user_context` renders inside
  "Important Notes", so it is always in the file the host reads first.
- **The bytes are fixed per deployment, and that is a grant rule.** The host
  checks each file against the manifest's `sha256` digest, and a changed
  manifest revokes the user's approval of the skill. `dialInSkill()` is memoised
  on the rendered text, and the template loads once at startup. So the digest
  moves only when a release or an override edit changes the guidance text. Treat
  such a change the way a tool-grant change is treated: say so in the CHANGELOG.
- **The server serves the extension itself, on the low-level `Server`.** The
  SDK's `SkillsExtension.attach()` takes an `McpServer` and serves skill files
  through its own resource template, and this server answers `resources/read`
  from one handler. So `server.ts` registers `skills/list` and `skills/get`
  (custom methods take the three-argument `setRequestHandler`), declares the
  extension in `SERVER_CAPABILITIES`, and adds a `skill://` branch to
  `readResource`. The SDK's `skillEntry()` still builds the manifest, digests and
  frontmatter checks, so none of that is hand-written. Both results carry their
  own `ttlMs`/`cacheScope`, because the extension requires them and `cacheHints`
  covers only the core cacheable set.
- **No `directoryRead`, and no skill file in `resources/list`.** Claiming
  `directoryRead` commits the server to `resources/directory/read` for every skill
  directory (the rule in "Answer every method the advertised capabilities
  imply"). Listing skill files would invite the ahead-of-need fetch the spec
  forbids hosts to make.
- **The tool and the prompt stay.** Skills are beta and Claude Code does not load
  MCP skills in cloud sessions, `claude -p`, the Agent SDK or Desktop
  connectors. Removing the tool would also drop a grant existing installations
  hold. `SERVER_INSTRUCTIONS` and each workflow plan's step 1 say the skill and
  the tool are the same guidance, so a host with the skill loaded does not pull
  the whole document in again.

The prompt's advertised **description** comes from the loaded template, not a
literal. A literal in the ListPrompts handler would make a
`prompts.local.yaml` override the loader honours everywhere else invisible on the
one surface a host shows the user. That is also why `advertisedPrompts()` is a
function rather than a module constant like `TOOLS` — the list is built per
request so a local override stays authoritative.

### The dial-in loop needs a termination policy

"Change one variable and re-pull" is not a complete loop. Without a policy for
**how far**, **which way after a reversal**, and **when to stop**, a model
suggests "a bit finer" indefinitely, oscillates around the target because
nothing shrinks the step after an overshoot, and never says "this is dialled
in".

`ADJUSTMENT_POLICY` in `prompts.ts` is that policy, spliced into
`dial_in_new_bag` and `diagnose_last_shot`. **It is text, not state, and that is
the whole reason it fits here.** The obvious implementation is a session object
holding the round history, and there is nowhere to put one — no database, no
persisted user state, and no protocol session to tell one conversation's calls
from another's. None of it is needed: the round history *is* the conversation
and the model already has it. The only missing piece is the policy for reading
it, so this adds no tool, no schema, and re-keys no permission grant.

Three details are load-bearing:

- **A `const`, not a function.** `apps/server`'s coverage gate is
  `functions: 100`, so a helper reached from only one render would fail the
  build outright. Shared rather than written into each plan twice, because two
  copies of a numeric rule drift.
- **A collapsed shot is excluded from direction-finding**, and the text names
  what the model will actually *see* — an event beginning `pressure fell` — not
  an internal concept. `phases[].events` is `string[]` with no discriminator
  field, so there is nothing else to key on. The converse is stated too: no
  event is not proof the puck held, and a shot whose profile names no phases
  produces no events at all because `extractPhaseSummary` returns before the
  detector runs.
- **The numbers are defaults, not the server's opinion.** Band, dose and grinder
  resolution are equipment-specific, which is what `user_context` already exists
  to override.

In `diagnose_last_shot` the policy sits above the closing ask, so the ask is
the last thing the model reads. The ask has its own heading, so it is not read
as part of the policy's last section. The policy has four rules that replace a
change: hold, stop, a collapsed shot and a misread one. The last two both say
to treat the shot as a round that did not happen. The ask names all four in
those words, so coming last does not let it overrule them. `prompts.test.ts`
pins both the order and the words.

### Which field to move, and the two levers that do nothing

`get_profile_info` reads a profile and `upload_profile` writes one; the middle —
which field to change for which symptom — is its own piece of knowledge. The
"Editing a Profile" section of `prompts.yaml` is that table, and it is in the
YAML rather than the plans because it is durable domain knowledge that every
plan already picks up by calling `get_dial_in_guidance` in step 1.

**The upstream table it came from could not be used as written, and that is the
part worth remembering.** Its paths are `preinfusion.stopConditions.time`,
`ramp.target.end`, `decline.target.time` — and there is no `preinfusion`, `ramp`
or `decline` key anywhere in the wire format. `phases` is a flat **array**, and
`phases[i].name` is *absent* on nearly every real profile because profiles built
on the machine's own screen carry no phase names. So the table addresses phases
by `type` and target shape, and says to read `definition.phases` first. Shipping
the dotted paths verbatim would have produced exactly the confidently-wrong edit
the section exists to prevent.

Two rows were corrected rather than copied, for the same reason:

- **`recipe.ratio` does not stop the shot.** It is informational and the machine
  does not enforce it, so the upstream "watery → lower the ratio" lever changes
  documentation and not coffee. The field that actually ends a shot on yield is
  `globalStopConditions.weight`.
- **`restriction` has no documented unit**, so no value can be advised for it —
  but the guidance says *preserve* it rather than zero it, and the misreading
  that correction guards against is easy to repeat: `websocket.md` L221 ("both
  always send `0`") is about **`ProfileManualDto.restriction`** — the live
  `BREW_MANUAL` setpoint, a different message (L213-216) — not about a phase's
  `restriction`. Nothing says a *phase's* restriction is unused,
  and `formatProfileDefinition` records the opposite from observation: a real
  lever profile sets it on sixteen of its nineteen phases. Telling a model the
  field is always zero invites it to normalise a lever profile's restrictions
  away while editing one field.

Every stated range sits inside `ProfileUploadInput`'s own bounds — guidance that
recommends a value the server then rejects is worse than none. The units section
repeats `profileShape.ts`'s central trap on purpose: **nothing in a profile is
scaled by 10 while the shot time-series is**, and the machine fills malformed
fields with zero-value defaults rather than rejecting them.

**Phases are located by shape, and deliberately not by `target.start`.** The
obvious rule — a ramp is a phase whose `target.end` exceeds its `target.start` —
fails twice on this repo's own fixtures: `start` is optional and most real phases
omit it (meaning "continue from the previous phase"), and where it *is* present
it is often `0`, which makes a 3-bar preinfusion look like a ramp and invites the
model to push it to 5+ bar. The rule compares against the **previous phase's**
`target.end` instead, excludes the first phase from being the ramp, and says to
check `type` before touching `target.end` — whose unit is bar on a `PRESSURE`
phase and ml/s on a `FLOW` one, with nothing anywhere to reject the wrong one.

## MCP App (Shot Graph)

https://modelcontextprotocol.io/docs/extensions/apps

The `view_shot_graph` tool renders an interactive Recharts chart in MCP-compatible hosts.

- Uses `@modelcontextprotocol/ext-apps` SDK with React hooks (`useApp`, `useHostStyles`)
- Bundled as single HTML file via `vite-plugin-singlefile` (~840 kB)
- Served as MCP resource at `ui://shot-graph/app.html`
- Calls `get_shot_raw_json` (app-only visibility) to fetch data after render
- The tool's text never claims the chart was rendered. The chart is a `ui://`
  resource the host may not display, and "rendered above" had the model point
  a user of a host without MCP Apps at a chart that was not there. The request
  envelope does carry the host's declared UI capability
  (`io.modelcontextprotocol/clientCapabilities` → `extensions`
  → `io.modelcontextprotocol/ui`), but gating the wording on it waits on
  evidence of which hosts declare it — a host that renders without declaring
  would be told nothing was drawn. `tools/list` never varies by client.
- Supports shot comparison overlay; "Compare previous" calls
  `get_previous_shot_json`, which resolves the real previous id server-side
  rather than subtracting one from the current one
- A comparison the host asked for (`compare_shot_id`) shows "Loading..." in the
  header while it loads, as "Compare previous" does. Dismissing it is not
  one-way: the header then offers "Compare #N", which shows it again without a
  fetch. If the user dismisses a comparison of their own while the host is
  still answering its context update, the app does not ask the model to compare.
- "Compare previous" then asks the model to compare the two shots, and the
  numbers reach the model only through the model context. A host may hold a
  context update until the next user message, and the compare message is that
  message. So the app sends the comparison's context with
  `useModelContextSync`'s `flush`, waits for the host to answer, and only then
  sends the message. The debounced sync cannot do this: its timer fires after
  the message has gone.
  `flush` records what it sent, so the sync does not send it again, and it
  never rejects, so a refused update does not stop the message.
  `CompareWaitsForContext` holds the host's answer and pins the order. The
  summary describes the view on screen when the shot arrives, not when the
  user clicked: the lookup can take seconds, and the user can switch the view
  meanwhile. `SwitchViewDuringCompare` pins it.
- Fits the window in fullscreen. `AppShell`'s card is then one viewport tall
  and a flex column, and both views take the height the header leaves. The
  chart's ratio is CSS `aspect-ratio`, not recharts' `aspect`: `aspect` sizes
  from the width alone, and at 1280×720 it put the legend, the only series
  toggles, below the window. The `InAppShellFullscreen` stories pin it.

### The series registry

`SERIES` in `shot-graph/src/constants.ts` describes every stroke the chart can draw
— data key, metric, label, unit, colour, dash, axis, and `isComparison` — and
`ShotGraph.tsx` renders from it rather than from ten hand-written `<Line>` blocks.

It exists so that nothing identifies a comparison series by parsing its *display
name* — the alternative is a `"(cmp)"` substring matched independently by the
tooltip (to filter them out), the chart (to fade them), and the legend (spelling
the suffix out four times over). The suffix is only ever a label; nothing parses
it, and `SERIES_BY_KEY` is how a recharts tooltip payload entry finds out what
it is.

Two consequences worth keeping:

- **Areas and goal lines declare `tooltipType="none"`.** That is what lets the tooltip
  key off `dataKey` instead of sniffing names for "Area"/"Goal" — they never reach the
  payload at all.
- **Series set `isAnimationActive={false}`.** Recharts animates a line by rewriting
  `stroke-dasharray` every frame, and when the line already carries a dash it tiles the
  pattern across the whole path to do it: a 1800px path dashed `"1 3"` becomes a
  ~900-entry attribute string, rebuilt per frame, per line. It also means the rendered
  attribute never equals the declared pattern, so the encoding the accessibility story
  measures would not be the one the browser is holding.

Phase regions come from `phases.ts`, which segments on target-series transitions and
lets `profile.phases.length` bound the count — the same rule `apps/server`'s
`extractPhaseSummary` uses, so the chart and `get_shot_data` name the same phases.
Deliberately not an inference that de-duplicates boundaries with a magic
`MIN_GAP` and then throws the phase *names* away.

**That sameness is asserted, not merely intended.** The two implementations
detect candidates identically, and it is the *bounding* that keeps them
agreeing: unbounded, a real two-phase shot reads as seven phases — five typed
`"UNKNOWN"`, three of zero duration — while the chart draws two, and a docblock
claiming the two files match does nothing to stop that. `analysis.test.ts`
runs both implementations over `londiniumShot33`/`32` and compares count and
boundaries. They are the shots `packages/shot-graph` already ships for its
stories, reachable from `apps/server` through the package's `./fixtures` export, and
they matter because the divergence is invisible at `mockShotData`'s five points at
ten-second spacing. Anything that re-forks the two rules fails there. Recharts hoists every `Label` into a shared
z-index layer at the SVG root, which is why the labels carry `PHASE_LABEL_CLASS`: they
do not stay inside their own `.recharts-reference-area` group.

Temperature is a fifth metric, off by default (`hiddenByDefault` in `METRICS`, surfaced
as `DEFAULT_HIDDEN_SERIES`), on its own degrees axis. That axis is hidden on mobile, and
when it *is* shown the chart's negative right margin has to give way — recharts stacks
it outboard of the weight axis, and at `-30` its tick labels lay out past the right edge
of the SVG and get clipped, leaving an axis that reserves width and shows nothing.

### The collapse bands

The time chart shades a band over each pressure collapse the server reports.
`view_shot_graph`'s text names each event, and the model tells the user about
it, so the chart has to show the same fall. `extractCollapses` in `normalize.ts`
runs the server's own detector, `@gaggiuino/shot-graph/collapse`. A second copy
of its four gates would drift, the way the first-drip rule did. Four things are
load-bearing:

- **The band is the measured fall.** It runs from `startSec` to `endSec`, the
  span the sentence gives as "in 0.7s from 11.1s". Both are sample times, which
  matters because the time axis is categorical: an edge that is not one of the
  chart's own times has no position, and recharts drops the band.
- **A profile that names no phases gets no band.** The server reports events
  phase by phase, so it reports none for such a shot. A band the text never
  mentions is a fall the model cannot explain.
- **A fill, never a stroke.** The band is a `ReferenceArea` in the pressure
  colour at low opacity. The Chart accessibility story has no new stroke to
  measure. The bundle gains only the detector and its pairing, about 2.4 kB.
- **Only the primary shot is banded.** One band colour for two shots could not
  say which shot fell. Like the phases, a band marks a span of the shot, so it
  stays when the user hides a series.

The accessible description names each band in seconds. The model context names
each one in the tool text's own sentence, on the time view only, so the model
can match a band on screen to an event it has read. "Collapse bands agree with
the chart" in `analysis.test.ts` requires the chart's bands and the server's
events to read as the same sentences, over the captures, a synthetic collapse,
a fall in each phase, and a profile with no phases. The `CollapseBand` story
finds the band's edges on the pressure line at 11.1 s and 11.8 s.

### The second view: pressure against flow

`PressureFlowPlot.tsx` plots the shot as a parametric loop — pressure on y, flow on
x, traced in time order — and `ShotGraphApp.tsx`'s `viewMode` toolbar button switches between
it and the time chart. The time chart shares one x axis across every series, which is
right and cannot show the relationship these two metrics have with *each other*.

**Named for its two metrics, not as a "phase plot"**, which is the usual term for a
parametric trace and is unusable here: `phases.ts`, `PhaseRegion`,
`derivePhaseRegions`, `extractPhaseSummary` and `phases[].events` all already mean a
*profile* phase, and this view draws none of them.

Six things about it are load-bearing, and the first is why it was cheap enough to
build at all.

- **It draws no new stroke.** Flow is an *axis* here, so the plot renders `pressure`
  and `pressureCmp` — the registry's own entries, same colour, same dash. There is
  nothing new for the Chart accessibility story to measure and no new `--chart-*`
  token: the contract holds by construction. `PressureFlowPlot.stories.tsx`'s
  `SingleShot` asserts every rendered (stroke, dash) pair is a `SERIES` entry rather
  than trusting that, and it was verified to fail on a hardcoded colour.
- **It is a `Line`, not a `Scatter`.** Recharts' `computeLinePoints` maps the data
  array in order with no sort, and on a non-category axis x comes from each entry's
  own `dataKey` value — so a `Line` over `<XAxis type="number" dataKey="pumpFlow" />`
  is a true parametric trace, backtracking included. `Scatter` would draw the same
  points, *lose* which of them are consecutive, and cost +12.4 kB raw where the whole
  feature costs 4.2 kB. Adjacency is not *direction*, though — a loop reads the same
  traversed either way — so each trace carries a `ReferenceDot` at its start, filled
  for the primary and hollow for the comparison.
- **The comparison gets its own hidden `XAxis` with a shared explicit domain.**
  Recharts takes x from a single axis `dataKey`, so a comparison line left on the
  primary axis is plotted against the *primary's* flow — pairing a pressure from one
  shot with a flow from another at every point, and looking entirely plausible while
  doing it. The second axis fixes that and introduces the opposite hazard, two
  independently-scaled axes overlaying two incomparable loops, which is what the
  shared `flowDomain` is for. Its *lower* bound is computed rather than pinned at 0
  for the same reason: `allowDataOverflow` is false, so recharts widens a user domain
  to fit the data per axis, and a negative reading on one shot alone would slide the
  two loops out of registration. The `Comparison` story pins both halves and was
  verified to fail with the axis removed.
- **A merge artefact is dropped; a one-sided sample is kept so the path breaks.**
  These are two different holes and the distinction is the whole rule.
  `toChartData` mints a bare `{ time }` row wherever only the *other* shot has a
  sample — 73 of 172 rows on the repo's own comparison fixtures — and those say
  nothing about this shot. A sample that recorded a pressure but no flow has no
  horizontal position at all, and **recharts only breaks a path where the point is
  still in the array with a null coordinate**, so filtering everything incomplete —
  the tidy-looking version — silently draws the
  invented chord it was meant to prevent. Both fixtures carry equal-length arrays, so
  no real capture exercises it; `IncompleteSamples` is the story that does, asserting
  two subpaths, and it was verified to fail with the predicate flipped back to `&&`.
- **Both axes are labelled, at every breakpoint.** `ShotGraph` labels none of its
  four — it does not need to, because its legend names every series. This view has no
  legend at all, so an unlabelled scale would leave nothing on screen saying the
  numbers are pressure. Both views take the pressure range from one constant,
  `PRESSURE_DOMAIN` (`[0, 12]`) in `constants.ts`, rather than auto, so toggling
  views does not rescale the same shot.
- **`accessibilityLayer` is switched off explicitly, and omitting it would not do
  it** — recharts 3 defaults the layer *on*, which is also why `ShotGraph`'s explicit
  flag has never changed anything. The layer's only behaviour is moving a `Tooltip`,
  and this plot has none, so left on it stamps a focusable `role="application"` on the
  surface that tells a screen reader to stop intercepting keystrokes and then answers
  none of them. The container is therefore an `img` — a graphic with no interactive
  descendants — where `ShotGraph` needs `group` because its legend's toggle buttons
  live inside the same container. There is no tooltip because the comparison sits on
  its own x axis, and recharts resolves a tooltip's active point per axis: a shared
  readout would report one shot's coordinates while the pointer is over the other's
  curve, which is the cross-pairing the second axis exists to prevent.

`describePressureFlowPlot` in `a11y.ts` is separate from `describeChart` for the same
reason, and it is the reason worth keeping: almost every sentence `describeChart`
produces is time-domain ("over N seconds", "at N seconds", phases "from X to Y
seconds"), so reusing it would narrate a plot with no time axis in terms of one —
confidently, and wrongly. It says outright that the horizontal position of the
pressure peak is a flow, and it reads its endpoints from the samples actually *on* the
plot rather than from everything it was handed — the obvious `?? 0` on that read
reports an absent coordinate as a measured zero. It deliberately makes **no claim
about the loop doubling back**, which is the reading a viewer is most likely to draw
from the shape and would need a threshold this server has not earned.

`buildShotContextSummary` takes a `view` and returns early for the same reason:
telling the model "series currently plotted: pressure, flow" while flow is the *axis*
has it answer about a chart nobody is looking at. `viewMode` is in that memo's
dependency list because `useModelContextSync` drops a summary identical to the last
one, so a switch that did not change the string would be silently suppressed.

`ShotGraph`'s `hidden` prop is optional and controlled-when-passed. A view switch
unmounts `ShotGraph`; with the set living only inside the component, that unmount
resets it to the default while `ShotGraphApp.tsx`'s mirror — the copy
`updateModelContext` reports — keeps the user's choices. The legend and the
chart always agree with each other, since both
read the same value; what diverges is **the model's picture of the screen**, with
nothing rendered or logged to say so. `ControlledVisibility` remounts the chart and
was verified to fail uncontrolled. Optional so the stories that render `ShotGraph`
directly are unaffected.

### The app shell (`packages/ui`)

Host plumbing lives in `packages/ui/src/host/` so a second espresso view (steam
dashboard, shot trends) starts from the shell rather than a copy of the shot
graph. `ShotGraphApp.tsx` is composition: parse tool input, fetch, render.
`main.tsx` only mounts it, because a module that calls `createRoot` when it loads
cannot render in a story.

| Module | Responsibility |
| --- | --- |
| `useHostRoot` | `useApp` + `useHostStyles`, tool-input parsing, `toolInputEnd` when the input will not come, host-context tracking, mobile/desktop detection |
| `useServerToolData` | Fetch/slow/ready/error/retry state machine over `callServerTool`, with `retryable` for the error and a 60 s limit on every call |
| `useDisplayMode` | `requestDisplayMode`, gated on the host's `availableDisplayModes` |
| `useModelContextSync` | Debounced, deduplicated `updateModelContext`, plus `flush` to send one now |
| `toolResult.ts` | `readToolJson` / `describeToolError` / `isRetryable` — the only place a tool result is read |
| `shape.ts` | `checkObject`, `checkNumber` and the other checks a `readToolJson` caller builds its document check from, and `ShapeError` |
| `download.ts` | `canDownloadFiles`, `downloadTextFile`, `toCsv` |
| `layoutMode.ts` | Pure mobile-detection signals, unit-tested |

`ErrorBoundary` (`packages/ui/src/ErrorBoundary.tsx`) sits beside the
presentational components. It is the shell's one class component, because React
has no hook that catches a render error.

`useFocusHandoff` (`packages/ui/src/useFocusHandoff.ts`) sits there too,
because it reads the page and not the host. When a render removes the control
that has focus, it moves focus to the first successor that exists, so a
keyboard user does not land on `<body>`. `AppShell` takes a `ref` to its card,
which `useFocusTracker` takes as the container to watch. `ShotGraphApp` owns
the tracker above the error boundary, and the chart and the error view each
call `useFocusHandoff` with it. A render error swaps one for the other, and a
Retry swaps them back, so the side that takes over must know which control had
focus. "Keyboard focus and narration keep up with the view" has the rules.

Four rules the shell exists to enforce:

- **Never invent an error message.** `readToolJson` throws `ServerToolError`
  carrying the server's own text, and `describeToolError` passes it through
  untouched. The server writes its diagnostics to be actionable ("the machine
  may be powered off"); replacing them with "Failed to load shot data" throws
  that away. The app words a message itself only where the server never saw
  the fault: a document the app cannot read, a render error, tool input that
  names no shot, and a call the host cancelled. Each says what the app saw and
  nothing more. An unreadable document names no content, not JSON, or the path
  that has the wrong shape. A render error gives the error's own message.
- **Every host capability is gated before it is offered.** Fullscreen renders
  only when `availableDisplayModes` includes it; export only when the host
  advertises `downloadFile`. A button that silently does nothing is worse than
  no button. The gate has a second half: the app declares each display mode it
  offers in the `capabilities` it passes to `useHostRoot`, which `ui/initialize`
  sends as `appCapabilities`. The spec lets a host decline a mode the app did
  not declare, and then the fullscreen button would do nothing. The shot graph
  declares its modes in `handshake.ts`, which `ShotGraphApp.tsx` passes to
  `useHostRoot`, and `handshake.test.ts` checks the list.
- **Components stay presentational.** `AppShell`, `ErrorState`, and
  `ToolbarButton` take props, not an `App`, so Storybook renders every state
  and the hooks stay the only thing that touches the host. That includes the
  layout: `ToolbarButton` and `ErrorState` take the layout `mode`, and `Legend`
  takes a `size`. On mobile each control clears the 44 px touch-target
  guideline. `ToolbarButton` is 44×44, and `ErrorState`'s retry and each touch
  `Legend` entry are at least 44 px tall. These stories assert the sizes:
  `ToolbarButton`'s `Touch`, `AppShell`'s `MobileWithActions`, `ErrorState`'s
  `MobileBanner` and `Legend`'s `Touch`.
- **Never leave the card blank or stuck.** Each state ends in something the
  user can read, and offers Retry only where a retry could change the answer.
  - `ShotGraphApp` wraps the chart in `ErrorBoundary`. A render error then
    shows `ErrorState` with the error's own message, not an empty card. Its
    Retry mounts the chart again, which fetches the shot again. The error view
    also tells the model that no chart is on screen. The chart's own sync sends
    nothing when it unmounts, so the model would keep describing a chart the
    user cannot see.
  - The error views keep the fullscreen toggle. A fault that happens only in
    fullscreen throws again on Retry, so the user needs a way out. The display
    mode is read above the boundary, so it survives a remount of the chart,
    and that read must not throw: a malformed `availableDisplayModes` means no
    fullscreen.
  - The boundary is keyed on the tool input. New arguments from the host mount
    the chart from the start, as a new tool call would. A caught render error,
    a final compare failure and a dismissed comparison belong to the old shot,
    and none of them outlives it. A "Compare previous" still in flight belongs
    to it too. The chart's unmount marks it overtaken, so it sends the model
    neither its context nor its message.
  - The wait for tool input ends when the host cancels the call or sends
    arguments `parseToolInput` refuses (`toolInputEnd`). Both end in a final
    notice with no Retry: with no shot id there is nothing to fetch. Both
    notices keep the card and its fullscreen toggle, like the error views.
    Input the app can render wins over a later cancel or bad payload.
  - Connecting, waiting and the cancel are one `role="status"` node, at one
    place in one `AppShell`. React changes only its text. A screen reader
    announces a change to a live region's text, but not reliably a region
    that is added with its text already in it, so a new node could hide the
    cancel. `ToolCancelled` checks that the node is the same one. Refused
    arguments show `ErrorState` instead, and its `role="alert"` is announced
    when it is added.
  - A server call the host never answers ends 60 s after it was sent. It lands
    in the error state with Retry, like any transport fault. ext-apps'
    `callServerTool` restarts its timeout on every progress notification, so
    `useServerToolData` and `callServerToolData` pass
    `resetTimeoutOnProgress: false`. Otherwise a host that relays progress
    could keep the skeleton up for good.
  - A failure the server marks final (`retryable: false`, read from the
    result's `_meta`) shows no Retry. "There is no shot older than #32" also
    withdraws "Compare previous", which would ask the same question again.
  - Only the server's verdict hides Retry, by design. Every other failure
    keeps it, even one that a retry is unlikely to change, such as a stored
    shot with the wrong shape. The app keeps Retry wherever it cannot be
    sure. A Retry that fails again costs a click. A missing Retry on a fault
    that would clear leaves the user stuck.
  - While a comparison's failure shows, the header offers no compare button.
    The banner owns the Retry, so there is never a second button that does
    the same thing. This holds for "Compare previous" and for a comparison the
    host asked for.

`useHostRoot` seeds host context from `app.getHostContext()` on connect as well
as from `host-context-changed`. This is load-bearing: hosts send
`availableDisplayModes` in the initialize result and may never send it again,
so an app that only listens for the notification never offers fullscreen.

### Every document is checked where it is read

`readToolJson` takes a required `check`, and nothing else turns tool-result JSON
into a typed value. Before the check, a shot with no `duration` drew its time
as "NaNs" ("37.6g in NaNs"), and a shot with no `profile` threw inside render
and blanked the card.
Four things are load-bearing:

- **The checks are hand-written.** A schema library would do the same job, but
  its runtime would ship in a single-file bundle that the host loads on every
  render and that the bundle budget holds. `shape.ts` gives four small checks
  and a path helper, and `checkShotData` (`packages/shot-graph/src/shotData.ts`)
  builds the shot check from them.
- **`checkShotData` applies `ShotDataSchema`'s rule to each field.** `id`,
  `duration`, `datapoints` and `profile` are required. Every other declared
  field may be absent, but if it is present it must have its type. Keys the type
  does not declare are kept and not checked, so a new series from the server
  cannot stop the chart. A sample sent as a string is refused. Arithmetic
  coerces `"0"`, but `phases.ts` tests a flow target with `=== 0`, so a
  fill-to-extraction boundary would quietly disappear. `ShotData` declares
  `profile.name` and `profile.phases` optional, as the schema does, so the type
  promises only what the check proved. No test holds the check to the schema
  yet, so a change to one must be made to the other by hand.
- **The compiler holds the check to the type.** `SERIES` is a record keyed by
  every series `ShotDatapoints` names, so a series added to the type and not to
  the check fails `tsc`.
- **Only a `ShapeError` is a verdict on the document.** Any other error a check
  throws is a bug in the check, and `readToolJson` lets it through unchanged.
  Reporting it as a bad document would send the reader to the server for a
  fault in the app.

### Keyboard focus and narration keep up with the view

The axe gate checks the markup. It does not check what a keyboard or screen
reader user meets when the view changes. Four rules cover that, and stories
pin each one:

- In `ShotGraphApp.stories.tsx`, `KeyboardCompare`, `KeyboardCompareDesktop`,
  `KeyboardCompareFailsThenRetry`, `KeyboardNoOlderShot` and
  `KeyboardRestoreHostComparison` press keys with `userEvent.keyboard` and
  check focus after each step. `KeyboardRenderError` and
  `KeyboardRetryAfterRenderError` do the same across the error boundary.
  `HostComparisonLeavesFocusAlone` and `ClickAwayDuringCompare` put focus
  somewhere else first, and `ComparisonArrivesWhileAway` takes it out of the
  frame.
- In `ShotGraph.stories.tsx`, `KeyboardReadout`, `PointerLeavesReadoutEmpty`,
  `ClickedPlotLeavesReadoutEmpty`, `DescriptionFollowsMarkers` and
  `MobileMarkers` pin the readout and the description.

The rules:

- **Focus never falls to `<body>` in the compare flow, or across the error
  boundary.** Each step removes the button the user pressed. `useFocusHandoff`
  moves focus to the control that replaced it. That is "Dismiss comparison"
  when a comparison arrives, and the compare button after a dismissal or a
  banner Retry. When the compare fails, it is the banner's Retry, or the
  banner itself when the failure is final (`ErrorState` takes `tabIndex={-1}`
  for this). "Compare #N" and "Dismiss comparison" hand focus to each other
  the same way for a comparison the host asked for.
  - While the shot loads, the compare button is `aria-disabled`, not
    `disabled`, and ignores presses. A disabled button loses focus.
  - The hook moves focus only when the focused element left the page and focus
    is on `<body>`. So a comparison the host asked for cannot take focus from
    the user. An `autoFocus` on "Dismiss comparison" fails
    `HostComparisonLeavesFocusAlone`.
  - Focus the user moved to `<body>` stays there. A click on a part of the
    card that takes no focus does this, and fires `focusout` but no `focusin`.
    Chromium fires the same `focusout` when it removes the focused element. So
    the hook waits a microtask, and forgets the element only if it is still on
    the page.
  - The hook runs on every render of the chart's view, so a primary Retry also
    lands on the compare button when the chart arrives. A render error moves
    focus to the error view's Retry, and that Retry lands on the compare button
    the same way.
  - A control that goes while the frame has no focus is forgotten. The user is
    in another window or in the host page. A move on some later render, after
    they come back, would take focus from wherever they put it.
  - The two layouts build the header differently, so the flow runs in each.
    The story frame is narrower than the mobile breakpoint, and no host signal
    overrules a narrow window. So `KeyboardCompareDesktop` reports a wider
    `window.innerWidth` while it runs.
- **A comparison is said aloud.** A polite live region in `ShotGraphApp`
  announces each comparison (`describeComparisonShown`). It stays mounted
  across both views, so a view switch does not announce it again. A failure is
  the banner's `role="alert"` to announce.
- **The keyboard readout is spoken, and only for the keyboard.**
  `accessibilityLayer` makes the plot a focusable `role="application"`, and its
  arrow keys move the tooltip. The plot has a name ("Shot readings"), and its
  description says what the keys do. `ChartTooltip` reports its reading
  (`describeReading`) to a live region.
  - Focus does not show that the keyboard drives the tooltip. A click focuses
    the plot too, and then the pointer moves the same tooltip. A region that
    followed the pointer would announce each sample the pointer crossed, and
    re-render the chart for each one.
  - So the region speaks only after keyboard input. Focus on the plot turns it
    on when the last input on the page was a key (`useLastInput` in
    `ShotGraph.tsx`), and so does a key the plot handles. A pointer press or
    move on the chart, or focus that leaves the plot, turns it off. A window
    that gets focus back after a click says nothing. A modifier key alone is
    not keyboard input, because the Alt of Alt+Tab reaches the page before
    the window loses focus.
  - `ClickedPlotLeavesReadoutEmpty` records every text the region holds. A
    reading that one render put in and the next took out still fails it.
  - Recharts puts the legend before the plot in the page, so Tab reaches the
    legend buttons first.
- **The description names only the markers that are drawn.** `drawnMarkers`
  (`markers.ts`) decides which markers the chart draws. A marker goes with its
  series, and mobile drops "First drip". `ShotGraph` passes the one result to
  `renderAnnotations` and to `describeChart`, so the two cannot disagree. The
  description names each marker with its time, and names the compared shot's
  markers too. The peak's label on screen is its value alone ("9.3 bar"), and
  its place on the pressure curve says what it marks. So the description says
  "peak pressure 9.3 bar".

### Stories run the whole app against a fake host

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

## Design tokens and theming

`packages/design-system/src/tokens.css` is the **single source of truth** for token
values. Nothing restates them: `src/tokens.ts` parses the stylesheet (`?raw`) into
`DESIGN_TOKENS` / `TOKEN_GROUPS`, and the Colors and Token Reference stories render
from that, so the docs cannot drift from what ships. There is deliberately no
`COLORS`/`CHART_COLORS` constant object — that would be a hand-synced third
copy. `shot-graph/src/constants.ts` references the tokens as `var(--chart-*)`
strings, which is the one indirection that stays.

Dark mode is keyed on **`[data-theme="dark"]`**, the attribute
`@modelcontextprotocol/ext-apps` sets on `documentElement` (`applyDocumentTheme`,
called by `useHostStyles` with `hostContext.theme`). It is not a `.dark` class —
nothing in the stack applies one, so a `.dark`-keyed palette is dead code in
every real host.

`hostContext.theme` is optional, so a second copy of the dark block lives under
`@media (prefers-color-scheme: dark)` on `:root:not([data-theme="light"])` for hosts
that never send a theme. CSS cannot share one block between a selector and a media
query, so those two blocks are hand-duplicated — `assertDarkRulesAgree()` fails the
Token Reference story if they drift, naming the offending token.

Two gates run as Storybook `play` functions in `bun run test:stories`, because what they
assert is what the *browser* resolves a token to — design-system's own `vitest run` covers
the palette maths and nothing that needs a DOM (see Test coverage below):

- **Token Reference** asserts the dark blocks agree, that every dark override exists
  in `:root`, and that the table renders a row per token.
- **Colors** (`Light` and `Dark`) asserts the *browser* resolves every token to the
  value the stylesheet declares for that theme. This is the regression test for the
  dead-selector bug: point the dark block at anything the host does not set and the
  `Dark` story fails with the computed light value.

The Storybook decorator in `apps/storybook/.storybook/preview.tsx` sets `data-theme`
and `color-scheme` on `documentElement`, mirroring `applyDocumentTheme`. Do not
reintroduce a wrapper element — a hand-applied class makes dark stories pass while
every real host renders light.

### The chart palette contract

`--chart-*` carries an accessibility contract that a plain colour edit can silently
break, so it is measured rather than asserted in a comment. `packages/design-system/src/color.ts`
provides the maths (WCAG contrast, Machado 2009 CVD simulation, CIEDE2000) — itself asserted
against published reference values by `color.test.ts`, since a threshold check cannot tell a
correct number from a plausible wrong one — and the **Shot Graph/Chart accessibility** story
(`Light` and `Dark`) enforces two rules against what the *browser* resolves, so a host
overriding `--chart-*` is measured too:

1. Every stroke clears **3:1** against `--color-background-primary` (WCAG 1.4.11).
2. Every pair of strokes from *different* metrics is separable, either by colour under
   a protan **and** deutan simulation (≥17 ΔE00) or by a different dash pattern. Goal
   lines are exempt against their own metric — resembling it is the point.

**Colour alone cannot carry the series, and the second rule is not negotiable because
of it.** Under protan/deutan the palette collapses to roughly two hue poles plus
lightness; measured, `--chart-flow` and `--chart-weight-flow` land ~3 ΔE00 apart once
simulated, and a search over the full sRGB gamut only beats that by pushing one series
to a near-black navy. Pattern is what actually separates that pair, which makes
`SERIES_DASH` in `shot-graph/src/constants.ts` load-bearing rather than stylistic. That
file is the single home for the whole `strokeDasharray` vocabulary — series, goal lines,
comparison overlays, and chart furniture — because separate concerns kept laying claim
to it.

**The story's stroke list is derived from `SERIES`, not restated.** That matters most
for the comparison overlay: a comparison stroke carries its metric's colour, so the only
thing separating `weightFlowCmp` from `pumpFlowCmp` is the dash `comparisonDash` builds
for it — one long dash, then the metric's own rhythm. Deriving the pattern rather than
picking one flat comparison dash is what keeps the contract satisfiable; a single shared
pattern would put that pair back on the same dash *and* ~3 ΔE00 apart. Hand-listing the
strokes is how a new series ships unmeasured.

Two comparison strokes do share a dash — `pressureCmp` and `pumpFlowCmp`, both derived
from solid primaries. They are the pair whose colours are furthest apart, so rule 2 is
satisfied by colour. That is the contract working, not a gap in it.

Gating is on protan and deutan only. Tritanopia is ~0.01% of people and every blue/green
pairing collapses under it, so including it would reject any palette using both; the
story still renders the simulated swatches for review.

The legend draws each series' dash in its swatch. That is the encoding's key — drop it
and a viewer who cannot separate two series by hue has no way to read the chart.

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

**The server suite runs on Bun; its coverage run runs on Node.** `apps/server`'s `test` is
`bun --bun vitest run`. Without `--bun`, `bun run` honours vitest's `#!/usr/bin/env node`
shebang, so no test ran on the runtime that ships, and the two differ in ways that reach
the server (an empty 200 body: Bun's `response.json()` returns `null`, Node's throws, which
is why `jsonReader` parses text itself; a name that does not resolve carries `ENOTFOUND` on
the fetch error under Bun and on its `cause` under Node).
`test:coverage` stays on Node because V8 coverage is Node-only, so CI's two passes over the
suite are one per runtime. CI's Node comes from `.tool-versions` via `setup-node`, the same
major a developer's ratchet run measures on; `.tool-versions`' Bun pin is held to
`packageManager` by the skew step.

`vitest.config.ts` pins `GAGGIUINO_URL` in `test.env`, and that is load-bearing for the Bun
run: Bun loads `apps/server/.env` into every test worker on its own, and that file is the
developer's real deployment config. Unpinned, every request went to their actual machine's
URL, MSW refused each one, and 106 tests failed locally while CI (no `.env`) passed.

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

Coverage must not depend on whether `apps/server/src/data/*.local.yaml` exists. Override-merge
branches that execute *only* when one of those gitignored files is present make a
dev machine measure ~2 points above what CI can reach, and a threshold ratcheted on the dev
machine then fails every run on `main`. So the merge is
`mergeProfileOverrides` / `mergePromptOverrides`, pure functions taking the overrides rather than
reading them, and `readLocalOverrides` is exported so a test can point it at a temp directory. Both
sides of every branch are covered by `loader.test.ts` regardless of what is on disk. Keep it that
way: a test that writes a real `*.local.yaml` into `src/data/` would clobber a contributor's own
equipment configuration and put the disk back in the coverage number.

**A broken override stops the server; it is never ignored.** `readLocalOverrides` returns
`undefined` for `ENOENT` alone — any other read failure, and any YAML parse failure, is a
`ConfigError` naming the file — and both merges turn a schema failure into a `ConfigError`
naming the file and each bad key. An empty or all-comment file parses to `null` and counts as
no overrides. `index.ts` calls `loadProfiles()` and `loadPrompts()` inside its `ConfigError`
guard, so a bad override exits with `config.invalid` before the port binds. The two failures
this replaced were both silent at startup: a syntax error dropped the user's equipment context
with nothing logged, and a wrong shape threw a raw `ZodError` on every request — `prompts/list`
included, which is the mid-discovery JSON-RPC error that can make a host abandon discovery.
Same stance as a leftover `MCP_OAUTH_*` variable: a deployment holding a belief about this
server that is false should find out at startup.

`packages/ui`, `packages/design-system`, and `packages/shot-graph` are **intentionally
unthresholded**. Their coverage is the story render path measured by `bun run
test:stories:coverage` (see Storybook below), not per-package unit coverage. Do not "fix" this by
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

### The ruler is asserted, not just the readings

`color.test.ts` checks the maths the chart palette gate depends on, because a gate that
compares numbers against a threshold cannot notice that the numbers are wrong. Two of its
groups are worth not weakening:

- **`deltaE2000Lab` is asserted against the Sharma, Wu & Dalal (2005) reference set.** That set
  is published as *Lab* pairs and reaches values no sRGB colour can produce, which is why
  `deltaE2000` was split into an sRGB entry point and the Lab formula underneath — the
  reference data cannot reach the branches any other way. Those branches are the point: dropping
  the mean-hue wraparound, flipping the `rT` sign, or dropping the `G` factor each leave the
  formula returning plausible numbers, and each is caught by a different subset of the pairs.
- **`simulateCvd` is pinned to where the three sRGB primaries land**, not only to grey
  invariance. A *transposed row* — the failure #81 names — permutes coefficients whose sum is
  unchanged, so greys still map to themselves and the swatch table still looks fine. Six
  expected triples pin all eighteen coefficients in their correct positions. The projection
  test (simulating an already-simulated colour is a no-op) is the principled statement of the
  same property, but it is a ΔE00 tolerance rather than an equality, because gamut clamping
  makes it inexact — it misses a transposed *blue* row that the primary pin catches.

Every assertion above was verified to fail for the right reason by mutating the implementation
before landing. If you change the palette maths and a reference value fails, the reference value
is not the thing to edit.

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

`packages/design-system`'s `tsconfig.json` includes `stories` as well as `src` — the parser in
`tokens.ts` and the stories that consume it are both type-checked in CI. It also has a
`test` script (`color.test.ts`), but no `test:coverage`.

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
bun run size              # Assert the MCP App bundle size budget (--strict to require the artifact)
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
  `turbo run test:coverage`, an upload of the coverage reports, the bundle size budget, and an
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

Only `GITHUB_TOKEN` is required for `ci.yml` itself. Docker publishing (`docker.yml`),
release-please (`release-please.yml`), and the MCP registry publish (`publish-mcp.yml`) are
live — see Releases below. So is the Storybook Pages deploy (`storybook.yml`): the repo is
public and Pages builds from Actions, so a red run there is a real regression to chase.

## Storybook

`apps/storybook` renders co-located stories: story files live next to their component in
`packages/shot-graph/src` and `packages/ui/src`, plus standalone docs-style stories in
`packages/design-system/stories`. `main.ts` registers `@storybook/addon-mcp`,
`@storybook/addon-vitest`, `@storybook/addon-a11y`, and `@storybook/addon-docs`.

### Sidebar order and story titles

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

### Story smoke tests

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

### Story screenshots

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

### Autodocs

`@storybook/addon-docs` generates a **Docs** page for every component from its stories, JSDoc, and
react-docgen prop table, enabled with the `autodocs` tag applied project-wide.

Placement is load-bearing: the tag must be a literal named export in the project's own
`apps/storybook/.storybook/preview.tsx` (`export const tags = ["autodocs"]`) — Storybook merges
named preview exports with the default `definePreview(...)` export, but the docs indexer only
picks up project tags declared there, not tags nested inside the `definePreview` call itself. The
addon is registered in both `main.ts` (manager UI) and the `definePreview` `addons` array (docs
rendering), mirroring how `addon-a11y` is wired.

### Agent access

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

## Running without the machine

`bun run fake-machine` serves recorded `/api/*` payloads so the server has
something to talk to. `GAGGIUINO_URL=http://localhost:8080 bun run dev` then
gives a working `get_status`, `list_profiles`, `get_profile_info`,
`get_maintenance_status`, and two real ~190-sample captures for `get_shot_data`
and `view_shot_graph`. `/health` flips to `machine.state: "ok"` after the first
tool call, and fills `machine.versions` only once something reads `/api/settings`
— which is the observed-not-probed design being visible rather than asserted.

**It is split across two files, and the split is the whole design.**

- `apps/server/src/__fixtures__/fakeMachine.ts` — payloads and a pure
  `routeFakeMachine(method, pathname)`. Under `src/`, so it is type-checked, in
  the coverage set, and reachable from a test.
- `scripts/fake-machine.ts` — a port and a listener, nothing else. At the
  **repo root**, which is what keeps it out of the image: `apps/server/Dockerfile`
  copies `apps/server/src`, one file from `apps/server/scripts/`
  (`hash-passphrase.ts`), and parts of `packages/shot-graph` (see "Docker"), and
  root `scripts/` is never in the build context. `apps/server/scripts/` — the
  intuitive home, next to `generate-schemas.ts` — is in the context, so only that
  one-file COPY would stand between the fake and every published image.

Three rules keep it honest, and each replaced something easier:

- **Recorded, not invented.** A hand-written fake serves the types we *expect*,
  agrees with our schemas by construction, and proves nothing. The status payload
  is the repo's one hardware capture (decimal strings, real booleans); settings,
  profile definitions and maintenance come from the vendored reference; the shots
  are real captures reached through `packages/shot-graph`'s `./fixtures` export.
  `/api/profiles/all` is the one route with no recorded body anywhere — the
  reference gives it one line and no example — so its docblock says outright that
  its shape is `MachineProfileSchema`'s and its ids are the sparse set observed
  while verifying #105, rather than letting it look as recorded as the rest.
- **Validated by the real client, not by a restated schema.** `fakeMachine.test.ts`
  mounts the route table as one msw handler and drives `createClient` over it, so
  every payload goes through `jsonReader` → `safeParse` → `MalformedUpstreamError`.
  Parsing with the schemas directly would prove much less: only two are exported,
  and `MachineSettingsSchema` / `MachineMaintenanceSchema` are `z.looseObject({})`
  and accept anything — so those two are asserted through their tools instead.
  It mounts at `getMachineUrl()` rather than an invented host because that is
  where the process-wide client sends its requests, and that client is the one
  `handleToolCall` uses.
- **Writes are refused with a 501, not acknowledged.** The fake holds no state, so
  a faked `select_profile` is contradicted by the next `list_profiles`. Declining
  is the honest answer and it is what keeps this stateless — the moment it grows a
  mutable profile list it has become a second server.

Shot ids are offset by `FAKE_SHOT_ID_BASE` (900,000,000). The machine numbers
shots small and sequentially, so a fixture shot sharing an id with a real one is
one that can be mistaken for the user's in a conversation or a bug report. The
gap between the two synthetic ids is deliberate too: it makes `walkShotsBack`
absorb 404s rather than walk a tidy contiguous run.

**It does not replace hardware.** It cannot reproduce the 503 an ESP32 returns
while writing a shot to flash, its one-request-at-a-time serialisation, the
WS-only profile update path, or a firmware revision's type inconsistencies. The
value is confined to process-level and in-host paths — which are real, since the
MCP App had never been rendered in a real host without a machine.

`.dockerignore` excludes every `*.test.ts`, every `__fixtures__` file and
`test-setup.ts` from the image. The runner `COPY`s all of `apps/server/src`, so
without those exclusions the whole test scaffolding ships — unreachable at
runtime (msw is a devDependency the runner never installs) but present — and the
exclusion is what makes "the fake never ships" true of its payloads and not just
its executable.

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

## The HTTP surface

`index.ts` is bootstrap only — read the environment, serve, wire the signals —
which is why it stays out of the coverage set. Everything it delegates to is
covered:

- `http.ts` — `createFetchHandler({ security })` returns a `fetch` plus a
  `shutdown`. Tests drive it with real `Request` objects and never bind a
  port. The `/mcp` half is the v2 SDK's `createMcpHandler`; see One protocol
  revision below.
- `mcpAuth.ts` — `loadSecurityConfig` / `checkRequest` / `describeSecurity`,
  plus `handlePreflight` / `corsHeaders`. `checkRequest` runs the whole gate in
  order and returns a `GateOutcome`: the grant to proceed with, or the
  `refusal` to send and its `reason`.
- `mcpTestClient.ts` — the 2026-07-28 wire client the suites share
  (excluded from the coverage set with `test-setup.ts`; it is scaffolding).

Five things about the gate are load-bearing:

- **`/health` is routed before it.** The container HEALTHCHECK presents no
  credential and no `Origin`; a liveness probe that needs a token reports the
  token's health.
- **Origin is checked before the token.** Otherwise the 401/403 split tells an
  unauthenticated cross-origin prober whether authentication is configured at
  all. The token is not even verified until Origin and Host pass, so a refused
  probe never makes this server call its IdP. `checkRequest` owns that order
  and takes no precomputed result. `http.ts` once authenticated first and passed
  the result in, which kept the 403 but still verified every refused token
  (#176).
- **An absent `Origin` always passes.** Non-browser clients (Claude Desktop,
  `curl`) send none, so the empty default allowlist blocks exactly the
  browser-initiated cross-origin case and nothing else. That is what lets the
  default be deny-all without breaking every install.
- **An allowed origin gets CORS headers, not just a pass.** Clearing
  `checkOrigin` is half a cross-origin request; without
  `Access-Control-Allow-Origin` on the way back the browser discards a response
  the server was happy to send, so `MCP_ALLOWED_ORIGINS` allowed an origin that
  still could not talk to the server. `http.ts` wraps every answer past the
  preflight, the gate's own 401 and 403 included: a 401 the page cannot read is
  a challenge it cannot answer. That includes the Host refusal: an allowed
  origin, and under `MCP_ALLOWED_ORIGINS=*` any origin, can read that its Host
  was refused. It learns nothing more, and the request is still refused. An
  origin off the allowlist still gets no headers, so its 403 stays unreadable.
  `handlePreflight` answers `OPTIONS` — an unanswered preflight is a 405 and a
  dead browser client — and allows `POST` only, since `GET` and `DELETE`
  always answer 405.
  `Access-Control-Expose-Headers: WWW-Authenticate` is mandatory. It is not
  CORS-safelisted, and it carries the 401's metadata pointer and the 403's
  scope step-up, so a page that cannot read it cannot authenticate. The list
  used to name `mcp-session-id`, which no response has carried since protocol
  sessions were removed. That header and `last-event-id` stay *allowed* on
  requests, so a client that still sends them passes the preflight; the server
  ignores both. Preflights settle *before* the token check, because a browser
  sends `OPTIONS` with no `Authorization` header by design; they still require
  an allowlisted Origin.
- **Every rejection is logged** (`security.rejected`, with method, origin,
  status and reason). A silent 401 or 403 leaves the two failures an operator
  actually hits indistinguishable from the server being unreachable. The reason
  is `origin-not-allowed`, `host-not-allowed`, or the token failure, because an
  Origin and a Host refusal are both 403s.

Validation runs as middleware in `fetch`, ahead of the SDK handler: a
rejected request costs nothing, and the v1 SDK's transport-level equivalents
(`enableDnsRebindingProtection` and friends) were deprecated in favour of
exactly this shape before the v2 migration removed them entirely.

**Every request body is read with a byte cap (#253).** Bun's default
`maxRequestBodySize` is 128 MiB, and the routes used to read whatever arrived:
a 100 MiB `client_id` on the public `/oauth/token` was read whole and then
logged whole. Three bounds now hold:

- `/oauth/authorize` and `/oauth/token` read at most `MAX_FORM_BYTES` (16 KiB,
  in `oauth/authServer.ts`). A real body is under 1 KiB. A larger one gets a
  413 page or a 413 `invalid_request`. The consent form carries a signed copy
  of the authorization request, the client's `state` included, so
  `GET /oauth/authorize` refuses a request whose token would be longer than
  `MAX_CONSENT_TOKEN_CHARS` (half the cap). Without that, a client with a long
  `state` got a consent page whose every submission was a 413.
- `/mcp` reads at most `MAX_REQUEST_BODY_BYTES` (1 MiB, in `http.ts`) and
  answers a larger one 413 with `-32000`, the SDK's code for the same refusal,
  plus an `mcp.body_too_large` record. The largest real request is an
  `upload_profile` call, and `http.test.ts` builds the largest one the schema
  allows: about 26 KiB pretty-printed. The cap applies after the gate, so on
  a gated server a caller with no token gets its 401 before a byte is read,
  for any body Bun lets through.
- `index.ts` gives `BUN_BODY_LIMIT_BYTES` to `Bun.serve`. It is twice the
  `/mcp` cap, and **it must stay above every route's own cap.** Bun answers a
  body over its limit with a bare 413: no JSON-RPC error, no log record, and
  ahead of the gate. When the two were equal, that was the answer every
  oversized `/mcp` body got, and the handler's refusal never ran in
  production. Now Bun answers first only for a body that declares more than
  2 MiB. A chunked body always reaches the handler, which stops reading at
  its cap. `index.ts` is outside the coverage set, so `http.test.ts` pins the
  constant instead.

`readRequestText` in `boundedBody.ts` does the reading. It refuses a declared
`content-length` over the cap before it reads a byte, and it counts the bytes
of a chunked body as they arrive. It shares its loop with `fetchBoundedJson`.
Bun does not decompress a request body, so there is no inflation to guard
against on this side.

`secretsMatch` hashes both values before `timingSafeEqual`. That is not
decoration — `timingSafeEqual` throws on a length mismatch, and the obvious
guard (`a.length !== b.length`) leaks the secret's length. Two HMAC-SHA256
digests are always 32 bytes, and the key is random per call and discarded, so
the digest is evidence only within the call and cannot be password storage —
which is what CodeQL keeps mistaking it for. Its only caller is
`verifyPassphrase`, which passes the two scrypt outputs it has
just derived; that makes "do not put a KDF in here" easier to argue, not
harder, since one has already run.

`scripts/test-auth.sh` is the **OAuth discovery probe**, and it is meant to run
from **outside the LAN**. It automates Anthropic's own diagnostic checklist: both
well-known documents, `resource` matching the URL under test, the authorization
server's metadata (RFC 8414 with the OIDC fallback) advertising S256 and either
CIMD or a `registration_endpoint`, a `401` carrying `resource_metadata` and
`scope`, no cross-host redirect, and origin validation. Probing localhost tests a
path no connector takes, and the failure that bites most often — `MCP_PUBLIC_URL`
disagreeing with the URL the user typed — is invisible there. `jq` is optional;
the status-code checks still run without it.

### One protocol revision

The 2026-07-28 MCP revision removed the `initialize` handshake and
protocol-level sessions: every request carries its protocol version, client
info and client capabilities in `_meta` (mirrored into `MCP-Protocol-Version` /
`Mcp-Method` / `Mcp-Name` headers), and the server answers each one
statelessly. This server serves that revision and nothing else. The v2 SDK
(`@modelcontextprotocol/server`, with the schemas in
`@modelcontextprotocol/core`) does the work: `http.ts` builds one
`createMcpHandler(() => createServer(), { legacy: "reject" })` and the SDK does
the header–body validation, `server/discover`, `resultType`, the
`ttlMs`/`cacheScope` stamps (from the `cacheHints` server option), per-result
`serverInfo`, and the refusal of the old revision.

It was dual-era through 4.x, serving 2025-era clients through the SDK's
stateless legacy fallback. The fallback went once Claude (claude.ai web and
mobile, Desktop, Claude Code) spoke 2026-07-28 — the same move
`ljcl/intervals-mcp#36` made. `git log` has the dual-era shape if it is ever needed again.

Things worth not re-breaking:

- **A 2025-era request is refused, with an answer the client can act on.** The
  SDK classifies on the request's `_meta` envelope, never the connection or
  the method name: a request with no `io.modelcontextprotocol/protocolVersion`
  claim — `initialize`, a bare `tools/call`, even a bare `server/discover` —
  gets HTTP 400 and `-32022`, with `data.supported: ["2026-07-28"]`. A
  2025-era notification gets 202 and is dropped, a JSON-RPC batch gets 400
  `-32600`, and GET and DELETE get 405. A modern `MCP-Protocol-Version` header
  on a body with no envelope gets a 400 naming the missing keys instead, so a
  half-migrated client is told what it left out. `http.test.ts` pins the
  refusals; `modern.test.ts` pins the rest.
- **The refusal is what makes the `Mcp-*` headers trustworthy.** Only a
  request with an envelope goes through the SDK's header-against-body check
  (`-32020`). A legacy fallback served a claim-less `tools/call` whatever its
  `Mcp-Name` said, so a proxy rule keyed on that header — "block
  `delete_profile` at the edge" — could be walked past by naming a harmless
  tool in the header and the real one in the body. `http.test.ts` sends
  exactly that request and asserts it never reaches the machine. Put a
  fallback back and that test is the one that fails.
- **Every request is served statelessly, by one `createServer` factory.** No
  `Mcp-Session-Id` is minted, a stale session id from a 3.x-or-earlier
  deployment is ignored rather than 404ed, and there is no GET stream — it
  carried only server-initiated messages this server never sends (no
  `listChanged`, no subscriptions).
- **The refusal runs after the security gate and the scope gate.** `http.ts`
  parses each POST body once (the parse-error answer, the scope gate, and the
  SDK's `parsedBody` all read the same parse), a write call on a read-only
  token 403s before dispatch, and an unauthenticated 2025-era request gets the
  401, not the `-32022` — a prober learns nothing about the revision before
  it has a token. Auth stays an HTTP status.
- **The advertised surface is the tables, byte for byte.** `TOOLS`,
  `advertisedPrompts()`, `RESOURCES`, `RESOURCE_TEMPLATES` and
  `SERVER_CAPABILITIES` are the constants the one set of handlers reads, and
  `modern.test.ts` asserts the wire `tools/list` deep-equals `TOOLS`. The
  revision change moved no grant: `tool-contract.json` is unchanged by it.
  `callTool` in `server.ts` is the one dispatch-and-log layer, so "every call
  is one record" holds for every call.
- **`server/discover` carries `instructions`, and `serverInfo` a `title` and
  `websiteUrl`.** Under a host's deferred tool loading, tool names and these
  instructions are all the model sees at session start, and `get_status` does
  not say it belongs to an espresso machine. `SERVER_INSTRUCTIONS` names the
  entry points (`get_latest_shot_id`, `get_dial_in_guidance`) and says an
  unreachable machine means stop and ask; it points at the dial-in guidance
  rather than restating it. Hosts truncate at 2,048 characters, which
  `modern.test.ts` asserts, along with every tool name the text mentions
  existing. `SERVER_INFO` lives in `version.ts`, and `version.test.ts` holds its
  `websiteUrl` equal to `server.json`'s. Neither field is part of `tools/list`,
  so no grant moves.
- **The advertised `supported` versions list only `2026-07-28`.** It is the
  one revision this server serves, and it is what a refused 2025-era client
  reads to fall forward.
- **Resource not found is `-32602`**, the code the revision
  renumbered it onto (never the retired `-32002`). `readResource` returns the
  missing text as a value (`{ missing }`) and the handler throws the SDK's
  typed `ResourceNotFoundError` from it, whose `data` echoes the uri — how a
  client tells this `-32602` from ordinary invalid params.
- **No handler reads text off a caught exception into a response, on
  purpose.** Expected failures arrive as values (`tryRenderPrompt`'s
  `{ invalid }` and `callTool`'s `{ unknownTool }` become typed Invalid Params
  throws, `readResource`'s `{ missing }`, `callTool`'s `isError` results), so
  a genuine bug propagates to the SDK's error shaping instead of being
  dressed up as a caller mistake. CodeQL's stack-trace-exposure rule treats
  every catch parameter as a tainted source flowing to HTTP responses, and on
  this point it is right; the fix was this shape, not a suppression.
- **Cacheable results claim `ttlMs: 3600000` and the SDK's `private` scope.**
  An hour, because everything under them is a module-level constant that
  changes only on redeploy — the same fact behind the missing `listChanged`
  claims. `private` although nothing served is user-specific: the documented
  deployment gates `/mcp` behind OAuth, and a scope that forbids shared
  intermediaries caching across authorization contexts can never serve a
  gated answer to a caller the gate would refuse; `public` would only buy
  shared-gateway caching, worth nothing on a single-user server.
- **`subscriptions/listen` acknowledges an empty honoured set.** This server
  has nothing to put on the stream (every list is a constant), and the spec
  has the server omit every unsupported type from the acknowledgement; the
  SDK holds the stream open for the subscription's lifetime, and a client
  that saw the empty set has learned nothing will ever arrive on it.
- **Every validation refusal reaches the log** through the handler's
  `onerror` (`mcp.error`), for the same reason the gate logs
  `security.rejected`: a silent 4xx leaves a half-migrated or 2025-era client
  indistinguishable from an unreachable server. Tool failures stay `isError`
  *results* at 200. An unknown tool name is a `-32602` at 200, and no SDK
  `onerror` sees a handler's throw, so `callTool` logs that refusal itself.

### OAuth, and why an auth refusal is not a tool result

**OAuth is the only credential.** The 2.0.0 decision rested on one premise: on
a personal plan, the "Add custom connector" dialog offered an OAuth Client ID
and Secret and no request-header field, and a local stdio bridge cannot run on
iOS. A shared-secret header was then a control the owner could not use, and it
left the write tools permanently refused on the one deployment this repo is
built for.

**That premise no longer holds.** The dialog now has a **Request headers** field
for a fixed credential
(<https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp>),
and #278 tracks accepting a bearer token from it. Until that ships, the README says the
server reads no credential from that field, and `authenticate` has one
credential path rather than a precedence rule between two.

(`MCP_AUTH_TOKEN` was that shared secret, removed in 2.0.0. Nothing reads it —
a value still set today is somebody's stale `.env` line, and the only remaining
mention in code is the unauthenticated-startup warning, which names the removal
so that log line explains itself; `mcpAuth.test.ts` pins that the variable is
ignored rather than re-gating. The removal shipped behind a one-release
`ConfigError` tombstone rather than a silent delete, because an unread variable
is an ignored variable — a deployment gating `/mcp` with the token would
otherwise have come up open on the next image pull with nothing in the log.)

`oauth/` holds the resource-server half: `metadata.ts` (RFC 9728 document and the
`WWW-Authenticate` challenges), `tokens.ts` (sign/verify), `scopes.ts`, and
`scopeGate.ts`. OAuth is on when **both** `MCP_PUBLIC_URL` and
`MCP_OAUTH_SECRET` are set; either alone is a `ConfigError` at startup, because
silently falling back is how somebody exposes a tunnel believing it is gated.

Five things are load-bearing.

- **An authentication failure is an HTTP status, never an `isError` result.**
  This is one of two exceptions to "expected failures are results, not
  exceptions", and the only exception to "`handleToolCall` is the only dispatch
  point". The other exception to the first rule is an unknown tool name, which
  is a `-32602`. This one is a protocol fact rather than a style choice: a `200`
  carrying `isError: true` produces **no auth prompt at all** — Claude passes
  the text to the model as a tool result and moves on. Turning the 401 or the
  403 back into an `isError` would be correct by house style and would silently
  break the connector.
- **The scope gate therefore lives in `handleMcp`, before `mcp.fetch`.** Once a
  tool handler is running its return value is already destined to be wrapped in
  a `200`. The protected set is *derived* from the annotations, so a new write
  tool inherits the gate; `scopeGate.test.ts` pins the derived set so the
  inheritance stays visible. The derivation **fails closed**: every tool that
  does not say `readOnlyHint: true` is protected, so a tool that omits the hint
  is gated as a write. That is also how the MCP spec defaults the hint, so the
  gate and the host's approval prompt read an absent hint the same way.
- **Both scopes are named on an `insufficient_scope` 403**, never just the
  missing one — scopes from an earlier step-up are not reliably carried forward,
  and the value is cached per user per server for about fifteen minutes.
- **The well-known routes sit ahead of the gate, beside `/health`.** A document a
  client fetches *in order to* authenticate cannot itself require
  authentication. They are not mounted at all while OAuth is unconfigured, so an
  existing install is unchanged.
- **`MCP_PUBLIC_URL` never comes from the `Host` header.** It is what an access
  token's `aud` is checked against, and `Host` is attacker-controlled. Audience
  comparison goes through the SDK's `checkResourceAllowed` rather than a string
  equality, because Claude sends the RFC 8707 canonical form, which need not be
  byte-identical to what the user typed.

The 401's `resource_metadata` pointer is the part that actually fixes the
reported failure: without it claude.ai web and mobile fail against a URL Claude
Code connects to happily, because Claude Code probes `.well-known` as a fallback
and the hosted surfaces rely on the header.

### The built-in authorization server

`/oauth/authorize`, `/oauth/token` and
`/.well-known/oauth-authorization-server`, mounted by `oauth/router.ts` — a
factory, so codes, failed-attempt counters, the passphrase queue and refresh
generations belong to a handler rather than a process and two tests cannot see
each other's state.

`codes.ts` holds authorization codes and nothing else. Filling it requires the
passphrase, which is what makes its cap survivable — see the consent-token entry
below for the store that did not have that property.

**It is small because of CIMD.** The `client_id` *is* a URL; `/oauth/authorize`
fetches it, checks the document is self-referential, and checks `redirect_uri`
against its `redirect_uris`. No client registry, no `POST /register`, no client
secret. Claude only picks CIMD when the metadata advertises **both**
`client_id_metadata_document_supported: true` **and** `"none"` in
`token_endpoint_auth_methods_supported`; lose either and it goes hunting for a
`registration_endpoint` that deliberately does not exist. A test asserts the
pair, because `OAuthMetadataSchema` is what serialises the document and a schema
that dropped the flag would fail silently.

Things worth not re-breaking:

- **The two Claude documents are pinned as a fallback**, used only when the live
  fetch fails, and which path was taken is logged. The live document still wins,
  so a redirect URI Anthropic adds works without a release here.
- **`resolveClient` refuses anything that does not resolve publicly.** The
  `client_id` comes from the caller and this server fetches it, so without the
  guard a stranger aims it at the LAN. Loopback, RFC 1918, link-local
  (`169.254`, where cloud metadata lives) and `100.64/10` — the tailnet this
  server is probably inside — are all refused.

  **The tests assert the call count, not the return value**, because every
  `toBeUndefined()` in that file is satisfied equally by a guard that blocks the
  fetch and by one that fetches first and discards the result — and only one of
  those is a guard. Two tests stub DNS so a *hostname* resolves privately (an IP
  literal never exercises the resolve-then-decide path at all) and assert `fetch`
  was never called; one of them splits the answer public-then-private, which is
  what `every` is for and what a `some` would wave through. Both were verified to
  fail for the right reason by mutating the implementation before landing.

  `resolvesPublicly`'s docblock carries an **accepted residue**: it resolves
  the hostname and `fetch` resolves it again, so a short-TTL record can answer
  public for the check and private for the connection. Accepted because the fetch
  is https-only (which already excludes the plain-http LAN targets that motivate
  the threat), the response is never echoed, and the deployment is single-user.
  Closing it needs a custom undici dispatcher pinning the connection to the
  resolved address — **explicitly out of scope**, and recorded so a future reader
  treats it as a decision rather than an open action.
- **A fetched document is capped on the bytes that arrive, and nothing inflates
  them.** `boundedFetch.ts` makes this fetch and the external issuer's discovery
  and JWKS fetches. Bun's `fetch` inflates a compressed body by itself and ahead
  of the reader, so an 841-byte brotli body cost about 500 MiB before the old
  cap ran (#251). Three rules replace that cap. The request sends
  `accept-encoding: identity` and `decompress: false`. A response with any
  content coding but `identity` is refused before its body is read. The reader
  counts bytes as they arrive and aborts the fetch once they pass the cap. So a
  client document that a host serves only compressed is refused, and the
  pinned documents cover Claude's. The refusal is a header check, so it holds
  on Node too, where `decompress` does nothing. `boundedFetch.test.ts` uses a
  real HTTP server and the runtime's own `fetch`, captured before msw patches
  it, because a hand-built `Response` is never inflated. Its one test that
  states `decompress: false` directly runs on Bun only. Bun closes an unread
  connection by itself after about a second, so the tests that serve an
  endless body also check that the refusal aborted the request's signal.
- **Loopback redirect URIs ignore the port, everything else is exact.** RFC 8252
  §7.3 requires it for the IP literal, and Anthropic's guidance extends it to
  `localhost`, because Claude Code declares `http://localhost/callback` and then
  binds an ephemeral port. The exemption must not leak to remote hosts.
- **No RFC 9207 `iss` on the authorization redirect.** One self-hosted server
  correlated adding it with Anthropic's backend ceasing to call `/token` at all.
  Unconfirmed, and not worth testing on the owner's own connector.
- **`/oauth/token` reads `application/x-www-form-urlencoded`.** A JSON-only body
  parser answers 415 and the flow dies at the last step. Errors are RFC 6749
  codes — `invalid_grant`, never a custom one — because Claude's refresh
  handling keys on them.
- **Refresh tokens rotate**, and the new one is returned in the response that
  supersedes the old one. Replay detection is an in-memory generation counter,
  which is **bounded detection and not revocation**: a restart forgets it. A
  deliberate weakening for a single-user server, named in the code so it is not
  quietly undone.

  **The counter is monotonic per client, and every grant advances it.** The
  authorization code path used to mint a hardcoded generation 1 while leaving the
  counter where rotation had pushed it, so re-authorizing a connector that had
  already refreshed handed back a token *below* the high-water mark. It
  authenticated fine for one access-token lifetime and then died on its first
  refresh as `oauth.refresh_replayed` — this server refusing, as stolen, the
  credential it had itself issued a hour earlier. Re-consenting produced
  generation 1 again, so the loop was stable and looked like a client bug; only a
  restart, which empties the map, appeared to fix it. `claimGeneration` is the
  one place a generation is minted and both grants go through it. The consequence
  worth stating is that a second authorization for the same `client_id`
  supersedes the first, which is what reconnecting should mean.

  **The client is a claim (`cid`), never the `client_id` form field.** The field
  is caller-supplied and nothing verifies it, so keying the counter on it let
  anyone holding a stolen refresh token opt out of detection entirely: name a
  different client, land on a fresh counter, rotate undetected while the real
  client carried on in its own lane and nothing anywhere logged a thing (#163).
  A precondition of a leaked token, so not urgent — but replay detection is the
  *only* signal that would tell the owner a token had leaked, and being
  side-stepped by exactly that attacker is a weaker claim than the documented
  "bounded detection, not revocation", which is a statement about restarts.
  `issue` seals the client into the refresh token and `handleRefresh` reads it
  from there; the form field is a cross-check, refused when it is present
  and disagrees, accepted when absent because the token already answers it —
  the same present-but-wrong rule the code grant applies to `redirect_uri`.

  A refresh token carrying no `cid` is **refused**, not fallen back on. The
  fallback would leave the bypass open for the token's whole ninety-day life
  and, worse, let an attacker select that path by presenting an old token. The
  cost is one consent prompt at the deploy that ships it, because
  `invalid_grant` is what Claude re-runs the authorization flow on.

  `flow.test.ts`'s "keeps each client's rotation independent" runs two genuine
  authorizations, which is the only way to state independence at all — its
  earlier shape is worth remembering as a cautionary tale: asserting the
  property with **one** client's token presented twice under two different
  `client_id` values pins the bypass, as a feature.
- **Every refusal from `/oauth/token` is logged**, not only the two successes.
  A silent denial is indistinguishable in the log from an exchange that never
  happened, and those are opposite diagnoses: `oauth.authorized` followed by
  nothing means either the code was presented and refused (this server) or the
  client never came back for the token (not this server). `oauthError` writes
  `oauth.token_denied` with the grant, the client, and the same description the
  caller is given, so nothing that leaks is logged that was not already sent.
  `oauth.refresh_replayed` stays alongside it rather than folding into it — the
  `generation`/`seen` pair is what makes a replay attributable, and the gap
  between those two numbers is what exposed the grant bug above.
- **Every signed thing is domain-separated by HKDF `info`**, so a refresh token
  can never be replayed as an access token and a consent token can never be
  redeemed as either, even though one secret mints all three. `signToken` and
  `verifyToken` are typed against `BearerTokenKind` rather than `TokenKind`, so
  the split is a compile error as well as a different key. The separation test
  asserts the *reason* is `bad-signature`, not merely that the token was refused:
  a consent payload carries no `aud`/`iss`/`sub`, so it fails `decodeClaims` as
  `malformed` whatever key signed it — meaning a bare `ok: false` passes just as
  happily when the two share one key, which is the thing being tested.
- **The consent page's `request_token` is stateless, and that is an availability
  fix rather than a style choice.** The alternative — a key into a bounded map
  that `GET /oauth/authorize` fills *before* checking any credential — lets
  anyone who can reach that route park 65 requests, evict the consent page the
  owner has open, and turn their submit into "this page has expired" (#119). The
  GET path never consults the rate limiter — deliberately; a page that has asked
  for nothing yet should be free — so such a flood is unmetered, and raising the
  cap moves the number without changing the shape. So there is no store at all:
  `signConsentToken` HMACs the pending authorization plus an expiry under a third
  HKDF `info`, and there is nothing left to evict.

  This is the same bounded-map question the session-era transport registry
  answered the opposite way (an evicted MCP session got the spec's 404 and
  re-handshook on its own — survivable), and the difference was always the
  recovery path, not the capacity: an evicted consent page gets a dead end and
  a human who has to start over. Eviction *is* the attack here. The session
  registry has since left with protocol sessions themselves, which resolves
  its half of the question the strongest way — no map at all.

  **The stated cost is that a consent token is not single-use**, so a
  captured submission can be replayed inside its TTL. Acceptable, and the reason
  is worth keeping: the token carries no authority on its own, the passphrase is
  checked on every submission, and a submission an attacker captured *contains*
  that passphrase — so single-use never protected against the one attacker it
  looked like it did. A replay yields a fresh authorization code, and the code is
  where single-use actually lives. `jti` is in the payload so a seen-set could
  restore it later without putting a store back on the unauthenticated path — and
  it is what makes the retry page's token differ from the one just submitted,
  which would otherwise be byte-identical on a fast clock.

  `verifyConsentToken` rebuilds the `PendingAuthorization` field by field rather
  than spreading the payload — a spread passes along whatever extra fields the
  payload happens to carry under a signature that promises otherwise, which is
  exactly how the store this replaced leaked its own `expiresAt`.
- **A caller with no `x-forwarded-for` is never rate-limited, and scrypt
  never runs on the event loop.** Behind Tailscale Funnel no request carries
  the header, so the owner and a stranger look the same. They used to share
  one bucket, keyed `"unknown"`, and ten wrong passphrases from anyone then got
  the owner's correct one a 429 without a check (#252). The rule is that a
  bucket a stranger can fill must never refuse the correct passphrase. So
  `callerKey` returns `undefined`, not a sentinel string a caller could also
  send, and the limiter counts only named callers. Do not turn this back into
  a global counter.

  A named caller's attempt is counted before its check, in the same step as
  the `isBlocked` test. The check is async, so a failure counted after it let
  every concurrent request from one caller pass the test first: up to 32
  guesses, not ten. A correct passphrase resets the count, and an attempt the
  queue answers "busy" is refunded. `flow.test.ts` sends fourteen at once.

  That removed the only cheap refusal in front of scrypt, and it has two
  costs. Each check costs the server ~36 ms and the caller nothing. While
  `verifyPassphrase` used `scryptSync`, 200 wrong passphrases at once stalled
  `/health` and every `/mcp` call for seven seconds. And where the proxy
  strips the header, as Funnel does, nothing counts guesses. So the check is
  async `scrypt`, on a worker thread, and `passphraseQueue.ts` runs one check
  at a time for every caller and holds at most 32. That bounds the CPU to one
  core and the guessing rate to about 25 a second. The length of the owner's
  passphrase is still what stops guessing. A check past the cap gets a 503
  with the form again, and nothing is counted. So the queue is also a bucket
  a stranger can fill. The difference is what it takes: the queue keeps no
  memory and empties as checks finish, so it refuses the owner only while a
  stranger sends checks faster than scrypt finishes them. The lock needed one
  request every 90 seconds. `passphrase.test.ts` and `flow.test.ts` each
  assert that a check leaves the event loop free.
- **An unrecognised scope is dropped, not refused.** Claude appends
  `offline_access`; refusing the whole request over a scope this server does not
  model would break the flow it exists for.

The consent page (`oauth/consent.ts`) shows the **host of the `client_id` URL**,
never the self-asserted `client_name` — the host is the part TLS and the
self-reference check actually establish, and `client_name` is whatever the
document's author typed. `apps/server` has no dependency on
`@gaggiuino/design-system` and must not gain one; if the page grows a template
engine, that is a signal it is doing too much.

`MCP_OAUTH_PASSPHRASE_HASH` is **mandatory** whenever the built-in authorization
server runs — an unauthenticated consent page hands a token to anyone who finds
the URL, so it is a startup failure rather than a degraded mode. It is the one
place a real KDF belongs: scrypt to derive, `secretsMatch` to compare.

### Delegating to an external issuer

`MCP_OAUTH_ISSUER` puts the server in **resource-server-only mode**: the
built-in AS does not mount, protected-resource metadata advertises the external
issuer, and `externalIssuer.ts` verifies RS256/ES256 tokens against the issuer's
JWKS. Unset, nothing changes — the built-in AS is still the default.

**`publicOrigin` and `issuer` are two fields on purpose.** One field meaning
both — this server's public origin *and* the token issuer — is invisible while
they are the same string and wrong the day they differ, and
the distinction is load-bearing in one place above all: `metadataUrl` builds the
401's `resource_metadata` pointer, and building it from `issuer` would send a
client to the *IdP* for a document only this server publishes, breaking the exact
discovery path that header exists to fix. Rule of thumb: anything describing
*this server* takes `publicOrigin`, anything describing *who mints tokens* takes
`issuer`.

`OAuthConfig` is a **discriminated union** on `external`, not one interface with
optional fields. That is what lets `authenticate` reach `config.oauth.secret` in
the built-in branch without a `?? ""` fallback — which would have quietly
verified tokens against an empty key — and it makes `asAuthServer` a one-line
narrowing instead of a cast.

Five things in `externalIssuer.ts` are load-bearing:

- **The algorithm allowlist is a security control.** Only RS256 and ES256 reach a
  key import, and the check happens *before* the key lookup. That is what makes
  algorithm confusion unreachable: an attacker who signs `HS256` with the
  issuer's public key — which is public by design — presents an `alg` this server
  will not look up at all. `alg: "none"` dies in the same branch. A test asserts
  no network call is made for such a token, because the ordering is the property.
- **A `kid` miss may refetch, but not on demand.** Rotation has to work without a
  restart, so an unrecognised `kid` refetches the JWKS — and unauthenticated
  callers reach that path, since a token is checked before anything knows it is
  real. `REFETCH_COOLDOWN_MS` bounds it to one refetch a minute, turning a flood
  of random `kid`s into a no-op.
- **The discovery document's own `issuer` is checked** (RFC 8414 §3.3). Without
  it a redirect, or a typo landing on another tenant, silently substitutes a
  different key set for the one the operator named.
- **RFC 8414 inserts its well-known segment before the issuer's path; OIDC
  appends after.** For `https://idp/realms/home` those are genuinely different
  URLs, not a suffix apart, and Keycloak and Authentik issuers always carry a
  path. `parseIssuerUrl` therefore permits a path where `parsePublicUrl` rejects
  one, and normalises the trailing slash once so `iss` compares byte-for-byte.
- **No private-address guard, deliberately** — the opposite of `clients.ts`. A
  `client_id` arrives from the caller, so fetching it is an SSRF sink; this
  arrives from the operator's own environment, and pointing it at Authentik on
  the LAN or a tailnet is the intended deployment.

The discovery and JWKS fetches go through `boundedFetch.ts`, so the issuer must
send both documents uncompressed when the request asks for `identity`. A proxy
that compresses them anyway gets them refused, and the log says
`oauth.issuer_document_compressed`. The README lists this among what the
identity provider must do.

`MCP_OAUTH_SECRET` and `MCP_OAUTH_PASSPHRASE_HASH` alongside `MCP_OAUTH_ISSUER`
are a **startup failure, not an ignored setting**. Both belong to the AS that no
longer mounts, so a deployment carrying them holds a belief about this server
that is false, and silently dropping them is how that belief survives to the day
it matters.

`authenticate` and `checkRequest` are async, because fetching a key is. One
detail worth keeping: `checkRequest` calls `authenticate` only after Origin and
Host pass, and `http.ts` calls `checkRequest` rather than authenticating ahead
of it. So a cross-origin probe can never make this server call out to its IdP.

`writeToolDisabled` (`tools.ts`) answers only the third state — no authorization
server configured at all — as a single check on `oauth`.
That state must stay an `isError`: a 401 pointing at metadata that does not
exist produces Anthropic's documented "Couldn't reach the MCP server."

The startup warning for that state, `security.unauthenticated`, says what an
open `/mcp` allows: every read tool answers, and the write tools refuse every
call. It used to say anyone could control the machine, which overstated the
risk. `mcpAuth.test.ts` checks that it names every tool in `PROTECTED_TOOLS`.

### Logging, health, and startup validation

`logging.ts` writes one JSON object per line to stderr, each with an `event`
name (`tool.call`, `mcp.legacy_refused`, `security.unauthenticated`,
`config.invalid`, …). The level resolves **lazily on first use**, not at module
load — that is what lets `test-setup.ts` call `setLogLevel("silent")` and have
it apply regardless of import order. `createLogger` takes an injectable sink and
clock so `logging.test.ts` asserts whole records without capturing stderr; the
tool-call assertions in `server.test.ts` deliberately spy on the real
`console.error` instead, so the default sink stays in the loop.

**Every top-level string field is clipped to `LOG_FIELD_MAX_CHARS` (4096).**
Many fields are read off a request, and a caller chooses how long they are. The
clip is in `createLogger`, the one place every record passes, so a new event
cannot forget it (#253). The cap is sized for a stack trace. A `ZodError`
message can be longer, as the `reason` of `tool.error` when an output schema
fails, and it keeps its first issues. A clipped value keeps its start and ends
with its original length, which is the evidence an operator needs. Lists and
objects are not clipped, so a field that holds a list the caller sizes must
bound it at the source. `protectedToolsIn` names each tool once for that
reason: with every repeat kept, a 1 MiB batch made a 240 KB
`security.insufficient_scope` line.

Every tool call is one record with `tool`, `durationMs`, `outcome`, and the
calling host as `client` / `clientVersion`. On an expected failure it also
carries `reason` — the same actionable text the model got, because a bare
`"error"` throws away the only useful part. A genuine bug logs `tool.error` at
error level with the stack. A call that names no tool is one record too, at
warn, with `outcome: "unknown_tool"`. It is a refused request and the caller's
mistake, so it must not reach the error level an operator alerts on. A likely
cause is a host that calls from a stale tool list.

When the machine could not be reached, the record also carries `attempts` and
`upstreamReason`: the network error itself, through `ToolOutcome.logFields`,
which never reaches the model. Without it a timeout, a refused connection and a
name that did not resolve wrote the same record.

The fields reach the record on both paths an unreachable machine can take. The
dispatcher adds them when the error reaches its catch. A handler that catches
the error itself passes `unreachableLogFields(error)` on in its reply.
`list_profiles` and `get_profile_info` do this when they answer from the
bundled documentation, so their record says `ok` and still names the cause.
They answer that way after any upstream failure, so they use
`fallbackLogFields`. It adds `upstreamReason` for an HTTP error and for a body
this server could not read too, because an `ok` record has no `reason`.
The degraded catalog carries the fields into the `select_profile` and
`delete_profile` refusals. `upload_profile` and `delete_profile` pass them on
with their own advice. A new handler that catches `UpstreamUnreachableError`
must pass them on too, or its record hides the cause again.

The per-attempt timer aborts with a reason that names its limit
(`no complete response within 10000 ms`), because an abort with no reason says
only "The operation was aborted."

A call whose read was aborted logs `outcome: "aborted"` and `abortReason`:
"Connection closed" when the client went away, "this server is stopping" on a
stop. Its text goes into `reason` like any other expected failure.

The host comes from the request envelope's `io.modelcontextprotocol/clientInfo`,
which the SDK lifts off `params._meta` before a handler runs — read it from
`ctx.mcpReq.envelope`, because `request.params._meta` no longer has it. With no
`initialize` there is nowhere else to learn it, and "which host?" is the first
question when one host misbehaves and another does not. `callingClient` is loose:
a missing or malformed claim logs no name and still serves the call.

`mcp.legacy_refused` (warn) names a 2025-era client this server turned away —
`client`, `clientVersion` and `protocolVersion` from the `initialize` body, plus
`userAgent`. The SDK's `mcp.error` records the refusal itself but not who sent
it, and when a host stops working after an upgrade, this is the line that says
it still speaks the old revision. It is classified with the SDK's own
`isLegacyRequest`, so it can never name a request the handler served.

`index.ts` handles **SIGTERM as well as SIGINT** — `docker stop` sends
SIGTERM, so handling only SIGINT leaves the container killed after the grace
period with work still in flight. It stops the listener first, so nothing lands
on an endpoint that is shutting down. Then it calls `handler.shutdown()`, and
only then waits for the drain. `server.stop()` resolves when every request has
finished, and a read against a machine that never answers held it for its 20 s
deadline, past Docker's 10 s grace period: 19 s from SIGTERM to exit, measured.
`shutdown()` aborts the reads still waiting on the machine, and each such call
answers that the server is stopping: 14 ms, measured the same way. A write
already sent is not aborted, so it can still hold the stop for one attempt's
10 s timeout. `shutdown()` closes the SDK handler only once every `/mcp`
exchange has its response, because closing it ends the exchanges still open.

`/health` returns JSON (`buildHealth` in `health.ts`) and **stays 200 while the
machine is unreachable**. That is load-bearing: the container HEALTHCHECK reads
the status code, and the espresso machine is switched off most of the day.
Upstream state is a field, never the status code.

`machine.state` and `machine.versions` are observed from the requests the server
already makes (`recordUpstream` / `recordVersions` in `client.ts`), not from a
probe — the upstream is an ESP32
on Wi-Fi and a timer-driven ping would load the one device the caching layer
exists to spare. So an unused server honestly reports `unknown` and
`versions: null`. Any HTTP response counts as reachable, including a 404: it
proves the network path works. `resetClient` clears both observed values along
with the client, so one test's failed fetch cannot leak into the next.

The versions come out of the `/api/settings` aggregate the server already
fetches, which is why `GET /api/settings/versions` stays on `client.ts`'s
not-called list. `buildHealth` is **synchronous**, and `health.test.ts` asserts
it: fetching inside it would put the client's 20s overall timeout inside a probe
whose Docker `HEALTHCHECK --timeout=10s` fires first, so three consecutive
failures would restart a container whose only problem is that the espresso
machine is switched off — 2,880 requests a day to read a field that changes when
the user flashes firmware. The "a cache hit must never `recordUpstream("ok")`"
rule does not extend to versions: a version string is a fact about the machine,
not a claim that it is answering now.

`buildHealth` **projects** the three documented fields rather than spreading the
observed object. `MachineVersions` is loose — correctly, at the client boundary —
but `/health` is unauthenticated so the container's HEALTHCHECK can reach it, and
a spread would publish whatever key a future firmware adds under `versions`
without anyone deciding it should be public.

`config.ts` validates `PORT` and `GAGGIUINO_URL` before the port is bound and
names the offending variable. Unvalidated, a bad `PORT` binds NaN and a missing
`http://` in `GAGGIUINO_URL` surfaces much later as a failed fetch blamed on
the machine being offline.

A port that cannot be bound gets the same treatment. Uncaught, `Bun.serve`
prints a source excerpt and a stack trace, and a log pipeline that filters on
`event` shows nothing. `index.ts` catches the error, logs `server.listen_failed`
with `code`, `host` and `port`, and exits 1. `describeListenFailure` in
`config.ts` builds the record, and its message names `HOST` and `PORT` with
their values. It knows a bind failure by Bun's marks, `syscall: "listen"` and a
string `code`, and returns `undefined` for any other error, so a bug keeps its
stack. `config.test.ts` checks those marks against the real `Bun.serve`, and
`index.test.ts` starts `index.ts` on a port that is already held. Both run in
the Bun pass only.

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

- **Local sessions**: `gh project` commands. Discover ids with
  `gh project item-list 2 --owner ljcl --format json` and
  `gh project field-list 2 --owner ljcl --format json`.
- **Cloud and iOS sessions**: the `github-projects` MCP server from `.mcp.json`
  (auth via `GH_MCP_PAT`): `projects_list` / `projects_get` / `projects_write`,
  with the operation named in a `method` parameter. Field names
  (`field_names: ["Status"]`), single-select option names
  (`updated_field: {"name": "Status", "value": "Ready"}`), and
  `item_owner`+`item_repo`+`issue_number` item addressing all work — the
  numeric ids below are needed only by the gh CLI path.

Board constants: project number 2, owner `ljcl`, node id `PVT_kwHOABzAhM4BeYXa`,
database id `24741338`.

| Field | Node id | Numeric id | Options |
| --- | --- | --- | --- |
| Status | `PVTSSF_lAHOABzAhM4BeYXazhYzCy0` | `372443949` | Backlog `f75ad846`, Ready `a057814c`, In progress `47fc9ee4`, In review `2ba31d84`, Done `98236657` |
| Priority | `PVTSSF_lAHOABzAhM4BeYXazhYzCzg` | `372443960` | P1 `fc38b480`, P2 `d2ef2472`, P3 `5197fbf4` |
| Effort | `PVTSSF_lAHOABzAhM4BeYXazhYzCzk` | `372443961` | S `ed6278ac`, M `c5c30106`, L `7270adf2` |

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
