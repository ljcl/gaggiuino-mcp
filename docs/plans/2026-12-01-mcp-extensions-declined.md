# The 2026-11 MCP extensions: what this server adopted, and what it declined

Anthropic's announcement of 2026-11-24, ["MCP servers can now ship skills, run
tasks, and more with Claude"](https://claude.com/resources/articles/skills-over-mcp-tasks-and-more),
listed several features at once. Epic #301 adopted some of them. This note
records the rest, with the reason each was declined and what would change the
answer, so the question is not asked again from scratch. It follows
`2026-08-09-upstream-capabilities-declined.md`.

## Adopted

| Feature | Where it landed |
| --- | --- |
| SDK 2.4.0, the prerequisite for skills | #302 ([#310](https://github.com/ljcl/gaggiuino-mcp/pull/310)) |
| Skills over MCP: the dial-in guidance as the `espresso-dial-in` skill | #303 ([#312](https://github.com/ljcl/gaggiuino-mcp/pull/312)) |
| Elicitation: the user types the profile name before a delete | #304 ([#313](https://github.com/ljcl/gaggiuino-mcp/pull/313)) |
| Elicitation: the user picks between same-named profiles | #305 ([#314](https://github.com/ljcl/gaggiuino-mcp/pull/314)) |
| Tasks: decision to build `wait_for_shot`, behind two live checks | #306 ([#315](https://github.com/ljcl/gaggiuino-mcp/pull/315)), build in #307 |

`apps/server/AGENTS.md` and the topic files it lists describe each one;
`2026-11-27-tasks-and-live-telemetry.md` holds the Tasks decision.

## 1. File Uploads — declined, blocked by access rules

The extension (`io.modelcontextprotocol/files`) lets Claude send a file to a
server without passing its bytes through the context window. This server has
real uses for it: import a profile JSON exported from the Gaggiuino web UI, or
send a photo of a puck.

It cannot have them. Claude's documentation,
<https://claude.com/docs/connectors/building/files>, sets conditions this
deployment does not meet:

- **The connector must be linked to a Connectors Directory listing.** A
  connector added by URL gets no file transfers. This server is self-hosted and
  is always added by URL.
- **Anthropic must approve the storage hosts** (by email to
  `mcp-review@anthropic.com`), and the upload URLs must not redirect.
- **The extension is experimental.** Its repository,
  <https://github.com/modelcontextprotocol/experimental-ext-file-uploads>, says it
  is not part of the specification and expects breaking changes.
- **The upload flow needs storage this server does not have.** A tool answers the
  first call with `resultType: "upload_required"`, Claude's servers PUT the bytes
  to a staging URL, and the retried call reads them back after a digest check.
  The runner is `read_only: true` and persists nothing to disk, by design.

The user loses little. A profile JSON already reaches `upload_profile` as text in
its `profile` argument, which is the same definition `get_profile_info` returns.

Two smaller facts, recorded so nobody re-checks them: Claude's page names
`@modelcontextprotocol/server` 2.4.0 as the minimum TypeScript SDK, but the
extension's strings are not in the 2.4.0 package (checked when #302 landed). And
an upload-capable tool must be a new tool, not a change to an existing one, so
adding it later moves no existing grant.

**Reopen when** Claude allows file transfers to a connector added by URL, without
a directory listing or approved storage.

## 2. Enterprise Managed Auth — not applicable

It lets an organisation admin authorise a server once, so every member's
connector works without each of them signing in
(<https://claude.com/docs/connectors/building/enterprise-managed-auth>). This is
a single-user server, and its credential is moving toward a bearer token in the
connector's request headers (#278, #279). There is no organisation of users to
authorise.

**Reopen when** this server is deployed for a team that shares one machine.

## 3. Tool search — nothing to do

Hosts now load tool definitions only when needed, so at session start the model
sees tool names and the server's instructions and little else
(<https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool>).
This server already plans for that: `SERVER_INSTRUCTIONS` says what the server
is, where to start (`get_latest_shot_id`, `get_dial_in_guidance`), and that an
unreachable machine means stop and ask. `.claude/rules/server/http.md` "One protocol revision" records
why, and `modern.test.ts` holds the text under the 2,048-character limit hosts
truncate at.

## 4. MCP Apps — nothing new

The MCP Apps quickstart
(<https://claude.com/docs/connectors/building/mcp-apps/quickstart>) uses the same
`@modelcontextprotocol/ext-apps` SDK the shot graph already uses. One detail was
checked: the quickstart writes the tool's UI link under both the current key
`_meta.ui.resourceUri` and a legacy flat key `ui/resourceUri`, for older hosts.
`view_shot_graph` writes only the current key (`tools.ts`, and so
`tool-contract.json`). That is the key the MCP Apps specification defines, so
there is no change and no issue.

**Reopen when** a host that is known to support MCP Apps does not render the
chart. Adding the legacy key then is a `_meta` change, so it changes the tool's
advertised identity: a grant change, landed as a breaking release.
