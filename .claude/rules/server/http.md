---
paths:
  - "apps/server/src/{http,mcpAuth,boundedBody,index,config,health,logging,server,modern,mcpTestClient,version,tools}*.ts"
  - "apps/server/src/oauth/authServer.ts"
  - "scripts/test-auth.sh"
not-loaded-for:
  test-setup.ts: "It relies on the lazy log level, which logging.ts owns, and on the coverage exclusion, which vitest.config.ts owns."
  client.ts: "Its own docblocks give both reasons: liveness is observed, not probed, and the versions come from the settings aggregate."
---

# The HTTP surface

This is one of the server's topic files.
[`apps/server/AGENTS.md`](../../../apps/server/AGENTS.md) has the rules for
every server file and lists the other topic files.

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

## One protocol revision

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

## Logging, health, and startup validation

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
