---
paths:
  - "apps/server/src/{prompts,guidance,skills,loader,server,index,profileShape}*.ts"
  - "apps/server/src/data/**"
not-loaded-for:
  errors.ts: "formatFieldIssues only lists the fields. The closing advice that this rule keeps apart is added in server.ts and prompts.ts, which it loads for."
---

# MCP Prompts

This is one of the server's topic files.
[`apps/server/AGENTS.md`](../../../apps/server/AGENTS.md) has the rules for
every server file and lists the other topic files.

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

## One template, three surfaces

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

## The skill is the same text, loaded in pieces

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
  imply", in `apps/server/AGENTS.md`). Listing skill files would invite the ahead-of-need fetch the spec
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

## The dial-in loop needs a termination policy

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
  event is not proof the puck held. The detector reports no fall in a FLOW
  phase, and a shot whose profile names no phases produces no events at all
  because `extractPhaseSummary` returns before the detector runs.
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

## Which field to move, and the two levers that do nothing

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

## Local override files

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
