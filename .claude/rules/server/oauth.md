---
paths:
  - "apps/server/src/oauth/**"
  - "apps/server/src/mcpAuth*.ts"
  - "apps/server/src/{http,server,tools}*.ts"
  - "apps/server/scripts/hash-passphrase.ts"
---

# OAuth on the server

This is one of the server's topic files.
[`apps/server/AGENTS.md`](../../../apps/server/AGENTS.md) has the rules for
every server file and lists the other topic files.

## OAuth, and why an auth refusal is not a tool result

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
  point", both in `apps/server/AGENTS.md`.
  The other exception to the first rule is an unknown tool name, which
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

## The built-in authorization server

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

## Delegating to an external issuer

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
`oauth.issuer_document_compressed`. The README and `.env.example` both list
this among what the identity provider must do.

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
