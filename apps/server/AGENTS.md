# apps/server

These are the rules for every file in `apps/server/`. The root `AGENTS.md`
has the tool table, the environment variables, Docker and CI.

The other records of the server are in topic files in
[`.claude/rules/server/`](../../.claude/rules/server/). They are separate files
because a file that loads on demand gives only its first 40,000 characters.
Claude Code loads a topic file when it reads a file that matches the `paths`
list of that topic file. Another agent must read the topic file itself:
before you change a server file, read each topic file whose `paths` match it.
`bun scripts/agent-notes.ts --for <file>` lists them.

| Topic file | What it holds |
| --- | --- |
| [`upstream.md`](../../.claude/rules/server/upstream.md) | The vendored API reference and its errata, the cache, retries, shared reads and aborts of the client, and shot ids with gaps |
| [`shot-analysis.md`](../../.claude/rules/server/shot-analysis.md) | The collapse events, the deviation metrics and first drip, here and in the modules that the server takes from `packages/shot-graph` |
| [`profiles.md`](../../.claude/rules/server/profiles.md) | The profile catalog, the delete gates, the forms and the profile definition |
| [`guidance.md`](../../.claude/rules/server/guidance.md) | The prompts, the dial-in guidance and its skill, and the local override files |
| [`http.md`](../../.claude/rules/server/http.md) | The HTTP surface, the protocol revision, logging, `/health` and the startup checks |
| [`oauth.md`](../../.claude/rules/server/oauth.md) | OAuth, the built-in authorization server and the external issuer |
| [`fake-machine.md`](../../.claude/rules/server/fake-machine.md) | The fake machine, for work with no hardware |

## The tool contract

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
  why an auth refusal is not a tool result" in
  `.claude/rules/server/oauth.md`).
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

## The advertised surface is a permission-grant key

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

## Answer every method the advertised capabilities imply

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

## Tests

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
