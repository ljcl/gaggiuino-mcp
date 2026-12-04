---
paths:
  - "apps/server/src/{client,cache,history,errors,abort,health,maintenance,tools}*.ts"
  - "docs/upstream/**"
---

# The server's link to the machine

This is one of the server's topic files.
[`apps/server/AGENTS.md`](../../../apps/server/AGENTS.md) has the rules for
every server file and lists the other topic files.

## The vendored reference, and its errata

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

## The upstream is one ESP32 on Wi-Fi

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

## Shot ids have gaps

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
