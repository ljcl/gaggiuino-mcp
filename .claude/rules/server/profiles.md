---
paths:
  - "apps/server/src/{profileCatalog,profileDefinition,profileShape,profiles,confirmation,client,tools,errors}*.ts"
  - "apps/server/src/data/profiles*"
---

# Profiles on the server

This is one of the server's topic files.
[`apps/server/AGENTS.md`](../../../apps/server/AGENTS.md) has the rules for
every server file and lists the other topic files.

## The machine owns what exists; the YAML owns what it means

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

## Deleting is four gates, and each stops a different mistake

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

## On a host with forms, the user types the name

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

## The machine is also the authority on what a profile *does*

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
