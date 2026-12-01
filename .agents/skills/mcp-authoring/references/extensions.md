# Skills, Elicitation and Tasks

Three additions to MCP that change what a server can do beyond tools,
resources and prompts. Elicitation is in the core 2026-07-28 specification;
Skills and Tasks are extensions a server declares and a client opts into. All
three cost a stateless server something to get right, and the rules below are
where that cost goes.

Primary sources:

- Skills over MCP: <https://modelcontextprotocol.io/extensions/skills/overview>
- Tasks: <https://modelcontextprotocol.io/extensions/tasks/overview>
- Elicitation (2026-07-28): <https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation>
- Claude Code's behaviour for all three: <https://code.claude.com/docs/en/mcp>

## Which one, if any

| You need | Use | Not |
| --- | --- | --- |
| Procedure or reference the model should load only when a task needs it | **Skill** | A tool that returns a large fixed document on every call |
| A human decision in the middle of a call: confirm, choose, type | **Elicitation** (form mode) | A tool argument the model fills in for the user |
| A secret or a sign-in from the user | **Elicitation** (URL mode) | Form mode — the spec forbids secrets there |
| Work that outlasts one request: a job, a wait, an agent loop | **Task** | A tool call that blocks past the host's timeout |

All three are **beta or new on most hosts**. Keep a fallback that works on a host
without them, and check the client's declared capabilities on every request.

## Skills over MCP

A server publishes skills next to its tools. The host loads a skill only when the
task calls for it, and reads its supporting files one at a time.

- **Declare** `capabilities.extensions["io.modelcontextprotocol/skills"]`, and keep
  `resources`. Implement `skills/list` and `skills/get`, and serve every skill
  file through `resources/read`. Declare `directoryRead: true` only if you serve
  `resources/directory/read` for every skill directory: a capability is a
  promise to answer every method it implies.
- **URIs** are `skill://<skill-path>/<file-path>`. `SKILL.md` sits at the root,
  starts with YAML frontmatter holding `name` and `description`, and the last
  segment of the skill path must equal `name`.
- **The manifest is a contract.** Each `skills/list` entry lists every file with
  its size and `sha256` digest, and the host checks each file it reads against
  it. **A changed manifest revokes the user's approval of the skill.** So build
  the bytes once and serve them unchanged; a digest that varies between two
  requests asks the user to re-approve on every visit. A content change is a
  real re-approval, so say so in release notes, as you would for a tool change.
- **Split by when the model needs it.** The core method goes in `SKILL.md`;
  reference material goes in files `SKILL.md` links to, with one line each on
  when to read it.
- **If the same text is also a tool or a prompt, render it once.** Cut one
  rendering into files rather than keeping two copies, and test that every part
  of the rendering lands in exactly one file.
- **Keep the tool** if one served this text before. Skills are not on every
  surface (Claude Code does not load MCP skills in cloud sessions, `claude -p` or
  the Agent SDK), and removing a tool drops the grants users hold for it. Tell
  the model, in the server instructions, that the two are the same text, so a
  host with the skill loaded does not fetch both.
- **Do not list skill files in `resources/list`.** The spec forbids hosts to fetch
  them ahead of need, and listing them invites exactly that.

## Elicitation on a stateless server

On 2026-07-28 there is no session to hold a pending question, so elicitation is
multi-round-trip:

1. The server answers the call with an `InputRequiredResult`: `inputRequests`
   (an `elicitation/create` per question) and an opaque `requestState`.
2. The client shows the form, then sends **the same request again** with
   `inputResponses` and the `requestState` echoed back.
3. The handler runs from the top on the retry.

Rules that matter:

- **Check the client's declared modes on every request.** Bare
  `elicitation: {}` means form only; an object naming modes declares exactly
  those. Never send a mode the client did not declare. Keep the old behaviour
  for a client that declared none.
- **`requestState` is attacker-controlled input.** It round-trips through the
  client. Sign it (HMAC), give it an expiry, and verify it **before** the handler
  runs; the TypeScript SDK's `createRequestStateCodec` plus the server's
  `requestState.verify` hook do exactly this. Put in it what the answer is
  *about* — the tool, the record id, the options offered — and compare it with
  the call being served.
- **Re-check every precondition on the retry.** The world can change while the
  form is open. Nothing the first round saw is evidence on the second.
- **An answer with no valid state is not an answer.** Treat it as round 1 and
  ask again, so an answer only ever counts as a reply to a question the server
  asked.
- **Check the answer against what you offered.** A single-select value is
  whatever the client sent; refuse one that was not an option.
- **Handle `accept`, `decline` and `cancel`.** A decline is the user's answer, not
  a tool failure. Say plainly that nothing happened, and tell the model not to
  ask again unless the user does.
- **A form stops the model, not a stranger.** Any client with a valid token can
  invent an answer as easily as it can leave the capability out. Use a form to
  move a confirmation from text the model types to text the user types; keep
  authorization in auth.
- **Form mode never asks for secrets.** Passwords, API keys, tokens and payment
  details go through URL mode, and the server must check that the person who
  opens the URL is the one who started the request.

## Tasks

A tool can answer with a task instead of a result, and the host polls for the
outcome.

- **Opt-in is per request, not per tool.** The client declares
  `extensions["io.modelcontextprotocol/tasks"]` in each request's capabilities.
  **Never return a task to a client that did not declare it** — at least one SDK
  does not enforce this for you. Give that client a result it can act on instead.
- **The shape:** `tools/call` answers `resultType: "task"` with `taskId`,
  `status`, `ttlMs` and optionally `pollIntervalMs`. The host polls `tasks/get`,
  the only place the result is delivered; `statusMessage` carries progress.
  `tasks/cancel` is cooperative. States: `working`, `input_required`,
  `completed`, `failed`, `cancelled`.
- **Answer inside the per-request timer.** Accept the work, reply with the task,
  and do the slow part afterwards.
- **On a stateless server, put the state in the `taskId`.** A signed id carrying
  what the task needs (its inputs, its start time) lets every `tasks/get` work
  out the status from scratch, with no store to bound or lose. Claude Code limits
  a `taskId` to 128 printable ASCII characters, and reads `-32602` from
  `tasks/get` as "unknown task".
- **Do the work when the host polls, if you can.** A background loop per task
  keeps running after the host gives up. Doing one bounded step per `tasks/get`
  means a host that stops polling stops the work.
- **Decide what a restart means.** Tasks held in memory are lost on restart.
  Say what the user sees then, rather than finding out.
- **Check how the result reaches the model before relying on it.** A host may
  deliver a finished task into the conversation at once, or only on the user's
  next message. If the feature's value depends on the first, verify it on each
  host you care about.

## Checklist

- Capabilities declared only for what you serve; every implied method answered.
- The client's declared capabilities checked on every request, with a fallback
  for a client without them.
- Skill bytes fixed per deployment; one renderer for text shared with a tool.
- `requestState` and task ids signed, expiring, and verified before use.
- Every precondition re-checked on a retried request.
- Answers checked against the question that was asked.
- Decline, cancel and expiry each tested, and each leaves nothing done.
