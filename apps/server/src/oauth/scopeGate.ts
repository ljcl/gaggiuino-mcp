import { TOOL_DEFINITIONS, type ToolDefinition } from "../tools";

/**
 * Which tool calls need `espresso:write`, decided from the JSON-RPC body before
 * it reaches the MCP SDK.
 *
 * This check cannot live in a tool handler, and that is a protocol fact rather
 * than a style choice: once a handler is running, its return value is already
 * destined to be wrapped in a `200`. A `200` carrying `isError: true` produces
 * no authentication prompt at all — Claude passes the text to the model as a
 * tool result and moves on — so a refusal that is meant to trigger a step-up
 * has to be an HTTP status, which means it has to happen here.
 *
 * That makes this an exception to two rules in apps/server/AGENTS.md:
 * "expected failures are results, not exceptions" and "`handleToolCall` is
 * the only dispatch point". It is the only exception to the second. The
 * first has one more: an unknown tool name, which the `tools/call` handler
 * answers with `-32602`.
 */

/**
 * The names of the tools that need `espresso:write`: every tool that does not
 * say `readOnlyHint: true`.
 *
 * The derivation fails closed. Only an explicit `true` makes a tool a read. A
 * tool whose annotations omit `readOnlyHint`, or that has no annotations, is
 * protected like a write. The old test was `readOnlyHint === false`, and it let
 * a write tool with partial annotations through the gate with no scope check.
 * The MCP spec gives `readOnlyHint` a default of `false`, so a host also reads
 * an absent hint as a write. The gate and the host now agree.
 *
 * Takes the tools as a parameter so a test can pass a tool that
 * `TOOL_DEFINITIONS` does not hold.
 */
export function protectedToolNames(
  tools: readonly (Pick<ToolDefinition, "name"> &
    Partial<Pick<ToolDefinition, "annotations">>)[],
): ReadonlySet<string> {
  return new Set(
    tools
      .filter((tool) => tool.annotations?.readOnlyHint !== true)
      .map((tool) => tool.name),
  );
}

/**
 * The tools that need `espresso:write`, derived from the annotations rather
 * than listed.
 *
 * `readOnlyHint` is already the honest declaration of what a tool does, and it
 * is already asserted in both `server.test.ts` and `http.test.ts`. Deriving from
 * it means a new write tool inherits the scope gate instead of being forgotten;
 * a hand-written list is a second place to update and the one that gets missed.
 * A test pins the derived set to `{delete_profile, select_profile,
 * upload_profile}` so that inheritance stays visible rather than silent.
 * Another plants a tool with no annotations in `TOOL_DEFINITIONS`, to show
 * this set fails closed too.
 */
export const PROTECTED_TOOLS: ReadonlySet<string> =
  protectedToolNames(TOOL_DEFINITIONS);

function toolNameOf(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const { method, params } = message as { method?: unknown; params?: unknown };
  if (method !== "tools/call") return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { name } = params as { name?: unknown };
  return typeof name === "string" ? name : undefined;
}

/**
 * The protected tools this body invokes, each named once, in the order they
 * first appear.
 *
 * Arrays are handled as well as single messages: a JSON-RPC batch that slipped
 * one write in among reads must not pass because the first entry was harmless.
 *
 * Named once because the list goes into the 403's message and into the
 * `security.insufficient_scope` log record, and the caller chooses the batch.
 * With every repeat kept, a 1 MiB batch of one write made a log line of about
 * 240 KB. The logger clips long strings, not long lists.
 */
export function protectedToolsIn(
  body: unknown,
  tools: ReadonlySet<string> = PROTECTED_TOOLS,
): string[] {
  const messages = Array.isArray(body) ? body : [body];
  const names = messages
    .map(toolNameOf)
    .filter((name): name is string => name !== undefined && tools.has(name));
  return [...new Set(names)];
}
