import fs from "node:fs/promises";
import { createRequire } from "node:module";
import {
  GetSkillRequestParamsSchema,
  ListSkillsRequestParamsSchema,
  SKILLS_EXTENSION_ID,
  SKILLS_GET_METHOD,
  SKILLS_LIST_METHOD,
} from "@modelcontextprotocol/core/ext/skills";
import {
  type CallToolResult,
  CLIENT_INFO_META_KEY,
  INVALID_PARAMS,
  type InputRequiredResult,
  type ListResourcesResult,
  type ListToolsResult,
  ProtocolError,
  type ReadResourceResult,
  ResourceNotFoundError,
  Server,
  type Tool,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { linkAbort } from "./abort";
import { getMachineUrl } from "./client";
import { interactionFor, verifyRequestState } from "./confirmation";
import {
  describeAborted,
  describeUpstreamError,
  formatFieldIssues,
  ReadAbortedError,
  unreachableLogFields,
} from "./errors";
import { logger } from "./logging";
import { getAllProfilesText, getProfile } from "./profiles";
import { advertisedPrompts, tryRenderPrompt } from "./prompts";
import { dialInSkill, SKILL_FILE_MIME_TYPE } from "./skills";
import {
  TOOL_DEFINITIONS,
  TOOLS_BY_NAME,
  type ToolCall,
  type ToolDefinition,
} from "./tools";
import { SERVER_INFO } from "./version";

/**
 * Resolved once at startup via the `@gaggiuino/shot-graph` package's `./app.html`
 * export. Works in dev (workspace symlink) and in the Docker runner (pruned
 * workspace tree with built dist/ copied in).
 */
const SHOT_GRAPH_HTML_PATH = createRequire(import.meta.url).resolve(
  "@gaggiuino/shot-graph/app.html",
);

/**
 * Turn a tool's zod schema into the JSON Schema advertised over the wire.
 *
 * Input schemas are generated in `io: "input"` mode and output schemas in
 * `io: "output"` mode, which is what each side actually describes: the input
 * schema documents what a caller may send (so a coercing id schema advertises
 * both accepted forms), the output schema documents what we return.
 */
function toJsonSchema(
  schema: z.ZodObject,
  io: "input" | "output",
): Tool["inputSchema"] {
  const { $schema: _schema, ...rest } = z.toJSONSchema(schema, { io });
  return rest as Tool["inputSchema"];
}

function toMcpTool(tool: ToolDefinition): Tool {
  const mcpTool: Tool = {
    annotations: tool.annotations,
    description: tool.description,
    inputSchema: toJsonSchema(tool.inputSchema, "input"),
    name: tool.name,
    title: tool.title,
  };
  if (tool.outputSchema) {
    mcpTool.outputSchema = toJsonSchema(tool.outputSchema, "output");
  }
  if (tool.meta) {
    mcpTool._meta = tool.meta;
  }
  return mcpTool;
}

/** The advertised tool list, derived from the same schemas the dispatcher enforces. */
export const TOOLS: Tool[] = TOOL_DEFINITIONS.map(toMcpTool);

export interface ToolOutcome {
  /** The round-1 answer of a call that needs the user; `text` says why, for the log. */
  inputRequired?: InputRequiredResult;
  isError?: boolean;
  /** What the `tool.call` record says instead of ok/error, when that would mislabel it. */
  logOutcome?: string;
  /**
   * Extra fields for the `tool.call` record. Never part of the model's text:
   * the network error behind an unreachable machine is for the operator, who
   * otherwise saw the same record for a DNS failure and a refused connection.
   * Set by the dispatcher for an error that reaches it, and carried over from
   * a reply whose handler caught the error itself.
   */
  logFields?: Record<string, unknown>;
  /** `false` when a retry cannot change this failure. See {@link RETRYABLE_META_KEY}. */
  retryable?: false;
  structuredContent?: Record<string, unknown>;
  text: string;
  /**
   * The call named no tool this server has. That is the caller's mistake, not
   * a tool failure, so `callTool` answers it as Invalid Params with `text` as
   * the message, and never as an `isError` result.
   */
  unknownTool?: boolean;
}

/**
 * The result `_meta` key that marks a failure as final. `callTool` sets it to
 * `false` when a handler says a retry cannot change the answer, and leaves it
 * out otherwise. The shot-graph app reads it (`RETRYABLE_META_KEY` in
 * `packages/ui/src/host/toolResult.ts`, which must name the same key) and
 * shows no Retry for such a failure. `modern.test.ts` and `toolResult.test.ts`
 * each pin the same literal, so a rename on one side fails a test. The model does not read `_meta`, so the
 * key changes nothing it sees, and a result is not part of `tools/list`, so no
 * grant moves.
 */
export const RETRYABLE_META_KEY = "gaggiuino/retryable";

function describeInvalidInput(toolName: string, error: z.ZodError): string {
  return `Invalid arguments for ${toolName}:\n${formatFieldIssues(error)}\nCheck the tool's input schema and call it again with corrected arguments.`;
}

/**
 * The one place a tool call is validated and run.
 *
 * Input is parsed against the tool's zod schema before the handler sees it, so
 * no handler casts or guesses. Expected failures — bad arguments, a shot that
 * does not exist, a machine that will not answer — come back as `isError`
 * outcomes the model can act on. A name that matches no tool comes back as an
 * `unknownTool` outcome, a value like the others. Anything else is a bug and
 * is allowed to throw.
 *
 * A read aborted because the caller stopped waiting is logged as `aborted`,
 * not `error`: nothing failed, and the machine may be fine. That word is not
 * `cancelled`, which the record already uses for a user who dismissed a
 * confirmation form.
 */
export async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  call: Partial<ToolCall> = {},
): Promise<ToolOutcome> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    return {
      text: `Unknown tool: ${name}. tools/list names the tools this server serves.`,
      unknownTool: true,
    };
  }

  const parsed = tool.inputSchema.safeParse(args);
  if (!parsed.success) {
    return { isError: true, text: describeInvalidInput(name, parsed.error) };
  }

  let reply: Awaited<ReturnType<ToolDefinition["handler"]>>;
  try {
    reply = await tool.handler(parsed.data, call);
  } catch (error) {
    if (error instanceof ReadAbortedError) {
      return {
        isError: true,
        logFields: { abortReason: error.reason },
        logOutcome: "aborted",
        text: describeAborted(error),
      };
    }
    const actionable = describeUpstreamError(error, getMachineUrl());
    if (actionable === null) throw error;
    return {
      isError: true,
      logFields: unreachableLogFields(error),
      text: actionable,
    };
  }

  if ("inputRequired" in reply) {
    return { inputRequired: reply.inputRequired, text: reply.text };
  }

  if ("isError" in reply) {
    return {
      isError: true,
      logFields: reply.logFields,
      logOutcome: reply.logOutcome,
      retryable: reply.retryable,
      text: reply.text,
    };
  }

  if (!tool.outputSchema) {
    return {
      logFields: reply.logFields,
      logOutcome: reply.logOutcome,
      text: reply.text,
    };
  }

  // Parsing on the way out keeps `structuredContent` and the advertised
  // `outputSchema` in lockstep: a handler that drifts from its schema fails
  // here rather than shipping a payload the host cannot validate.
  return {
    structuredContent: tool.outputSchema.parse(reply.structured) as Record<
      string,
      unknown
    >,
    logFields: reply.logFields,
    logOutcome: reply.logOutcome,
    text: reply.text,
  };
}

/**
 * The capabilities `server/discover` advertises. Deliberately no
 * `listChanged` (and no `resources.subscribe`): every list this server serves
 * is a module-level constant, and `listChanged` is a promise to tell the host
 * to re-fetch — a re-fetch being exactly what re-keys the cached tools a
 * permission grant is stored against.
 *
 * The skills extension is declared without `directoryRead`: this server
 * serves `skills/list`, `skills/get` and the skill files through
 * `resources/read`, and nothing else the extension can imply. Claiming
 * `directoryRead` would commit it to `resources/directory/read` for every skill
 * directory — the same rule as answering every method a capability implies.
 */
export const SERVER_CAPABILITIES = {
  extensions: { [SKILLS_EXTENSION_ID]: {} },
  prompts: {},
  resources: {},
  tools: {},
} as const;

/**
 * The one JSON-RPC shape a `tools/call` answer takes.
 * A `type` rather than an `interface` because the SDK's handler signature
 * demands an implicit index signature, which only object type aliases carry.
 */
export type CallToolResultShape = {
  _meta?: Record<string, unknown>;
  content: Array<{ text: string; type: "text" }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};

/** The host that sent a call, as its request envelope names it. */
export interface CallingClient {
  name?: string;
  version?: string;
}

/**
 * Read `io.modelcontextprotocol/clientInfo` off a request's envelope. Every
 * 2026-07-28 request should carry it, and it is the only place a call names
 * its host: there is no `initialize` to remember it from. Loose on purpose —
 * a client that omits it, or sends a malformed one, still gets its call
 * served, just logged without a name.
 */
export function callingClient(envelope: unknown): CallingClient {
  if (typeof envelope !== "object" || envelope === null) return {};
  const info = (envelope as Record<string, unknown>)[CLIENT_INFO_META_KEY];
  if (typeof info !== "object" || info === null) return {};
  const { name, version } = info as { name?: unknown; version?: unknown };
  return {
    name: typeof name === "string" ? name : undefined,
    version: typeof version === "string" ? version : undefined,
  };
}

/**
 * A `tools/call` that named no tool. The `tools/call` handler turns it into
 * the SDK's typed Invalid Params error, the way `prompts/get` treats
 * `{ invalid }` and `resources/read` treats `{ missing }`.
 */
interface UnknownToolCall {
  unknownTool: string;
}

/**
 * Run one tool call and log it, whatever the outcome.
 *
 * The one dispatch layer, so the logging contract ("every call is one
 * record") holds for every call. Expected failures come back as `isError`
 * results, which is right for the model but would leave the operator blind
 * if nothing reached the logs. The record names the calling host, which is
 * what an operator needs first when one host misbehaves and another does not.
 */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  client: CallingClient = {},
  call: Partial<ToolCall> = {},
): Promise<CallToolResultShape | InputRequiredResult | UnknownToolCall> {
  const startedAt = performance.now();
  const finish = (
    outcome: string,
    fields?: Record<string, unknown>,
    level: "info" | "warn" = "info",
  ) => {
    logger[level]("tool.call", {
      client: client.name,
      clientVersion: client.version,
      durationMs: Math.round(performance.now() - startedAt),
      outcome,
      tool: name,
      ...fields,
    });
  };

  try {
    const outcome = await handleToolCall(name, args, call);
    if (outcome.unknownTool) {
      // No tool ran, so this is not a tool failure, and it is not our bug.
      // It is a refused request, so it logs at warn, like `mcp.error` and
      // `security.rejected`. A likely cause is a host that calls from a
      // stale tool list.
      finish("unknown_tool", { reason: outcome.text }, "warn");
      return { unknownTool: outcome.text };
    }
    if (outcome.inputRequired) {
      // Not a result yet: the client asks the user and calls again. Logged
      // with what it is waiting for, so a form nobody answered is visible.
      finish("input_required", { reason: outcome.text });
      return outcome.inputRequired;
    }
    const result: CallToolResultShape = {
      content: [{ text: outcome.text, type: "text" }],
    };
    if (outcome.isError) result.isError = true;
    if (outcome.retryable === false) {
      result._meta = { [RETRYABLE_META_KEY]: false };
    }
    if (outcome.structuredContent) {
      result.structuredContent = outcome.structuredContent;
    }
    // The text of an expected failure is written to be actionable, so it is
    // worth carrying into the log rather than a bare "error".
    finish(outcome.logOutcome ?? (outcome.isError ? "error" : "ok"), {
      ...(outcome.isError || outcome.logOutcome
        ? { reason: outcome.text }
        : {}),
      ...outcome.logFields,
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Reaching here means a bug rather than an upstream failure, so it logs
    // at error level with the stack the model result cannot carry.
    logger.error("tool.error", {
      durationMs: Math.round(performance.now() - startedAt),
      reason: message,
      stack: error instanceof Error ? error.stack : undefined,
      tool: name,
    });
    return {
      content: [{ text: `Tool error: ${message}`, type: "text" }],
      isError: true,
    };
  }
}

/** The advertised resource list. */
export const RESOURCES = [
  {
    uri: "gaggiuino://profiles",
    name: "Available Brew Profiles",
    description:
      "Documented brew profiles as a plain-text summary: type, suitable roast levels, target ratio, and target time for each. This is bundled documentation — call list_profiles for what is actually loaded on the machine.",
    mimeType: "text/plain",
  },
  {
    uri: "ui://shot-graph/app.html",
    name: "Shot Graph",
    description:
      "The interactive shot chart rendered by view_shot_graph. Hosts fetch this to display that tool's result; there is nothing here to read as text.",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
];

/**
 * The advertised resource templates.
 *
 * Declaring the `resources` capability commits the server to the whole
 * resource discovery flow, and `resources/templates/list` is part of it — the
 * spec's own message flow puts it immediately after `resources/list`. An
 * omitted handler answers `-32601`, which hosts treat as failed discovery,
 * tools included; answering it is also the only thing that advertises the
 * `gaggiuino://profiles/{id}` read path.
 */
export const RESOURCE_TEMPLATES = [
  {
    description:
      "Documentation for a single brew profile. Ids come from list_profiles or the gaggiuino://profiles resource.",
    mimeType: "text/plain",
    name: "Brew Profile",
    uriTemplate: "gaggiuino://profiles/{id}",
  },
];

/** A `type` for the same implicit-index-signature reason as {@link CallToolResultShape}. */
export type ResourceContents = {
  contents: Array<{
    _meta?: Record<string, unknown>;
    mimeType: string;
    text: string;
    uri: string;
  }>;
};

/**
 * Read one resource by URI, for the `resources/read` handler.
 *
 * A URI this server does not hold comes back as `{ missing }` — text written
 * for the caller — rather than a throw, so the handler stays the only place an
 * expected failure becomes an exception, and the exception it throws is the
 * SDK's typed `ResourceNotFoundError`: the SDK serialises it as `-32602`
 * (2026-07-28 retired the old `-32002` code in favour of Invalid Params)
 * without this module ever reading text off a caught exception into a
 * response body.
 */
export async function readResource(
  uri: string,
): Promise<ResourceContents | { missing: string }> {
  if (uri === "gaggiuino://profiles") {
    return {
      contents: [{ uri, mimeType: "text/plain", text: getAllProfilesText() }],
    };
  }
  const profileMatch = uri.match(/^gaggiuino:\/\/profiles\/(.+)$/);
  const profileId = profileMatch?.[1];
  if (profileId) {
    const profile = getProfile(profileId);
    if (!profile) return { missing: `Profile not found: ${profileId}` };
    return {
      contents: [
        {
          uri,
          mimeType: "text/plain",
          text: `# ${profile.name}\n\n${profile.description}`,
        },
      ],
    };
  }
  if (uri.startsWith("skill://")) {
    const text = (await dialInSkill())?.files.get(uri);
    if (text === undefined) return { missing: `Unknown skill file: ${uri}` };
    return { contents: [{ uri, mimeType: SKILL_FILE_MIME_TYPE, text }] };
  }
  if (uri === "ui://shot-graph/app.html") {
    const html = await fs.readFile(SHOT_GRAPH_HTML_PATH, "utf-8");
    return {
      contents: [
        {
          uri,
          mimeType: "text/html;profile=mcp-app",
          text: html,
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    };
  }
  return { missing: `Unknown resource: ${uri}` };
}

/**
 * What a host with tool search on loads before any tool schema.
 *
 * Under deferred tool loading only tool *names* and these instructions reach
 * the model at session start, and a name like `get_status` does not say it
 * belongs to an espresso machine. So this says three things the names cannot:
 * what the server is, where to start, and that an unreachable machine means
 * "stop and ask" — every tool that reads the machine fails the same way, and
 * each one still makes the user wait for an attempt. Hosts truncate at 2,048
 * characters, and `modern.test.ts` holds it under that. It deliberately does
 * not restate the dial-in guidance; it points at the tool that serves it.
 */
export const SERVER_INSTRUCTIONS = [
  "This server reads one Gaggiuino, a modified Gaggia espresso machine, and its shot history, and can switch, save and delete its brew profiles.",
  "For the shot just pulled, start with get_latest_shot_id (its id and outcome metrics), then get_shot_data for the phase breakdown. list_profiles shows what the machine holds.",
  "Call get_dial_in_guidance before giving dial-in or profile advice: it carries the user's equipment and how to read a shot.",
  "The same guidance is published as the espresso-dial-in skill, which loads its reference sections only when needed; if the skill is loaded, do not also call get_dial_in_guidance.",
  "The machine is one ESP32 on Wi-Fi and is often switched off. If a tool says it cannot reach the machine, stop and tell the user rather than trying other tools, which fail the same way until the machine answers. get_dial_in_guidance and list_profiles still answer from bundled documentation.",
  "select_profile, upload_profile and delete_profile change the machine: call them only when the user asks, after confirming with them.",
].join(" ");

/**
 * How long a client may cache the static surface (`server/discover` and the
 * four list/read methods, the 2026-07-28 revision's closed cacheable set).
 *
 * An hour, because everything under it is a module-level constant that changes
 * only on redeploy — the same fact behind the missing `listChanged` claims.
 * `cacheScope` stays on the SDK's `private` default although nothing served is
 * user-specific: the documented deployment gates `/mcp` behind OAuth, and a
 * scope that forbids shared intermediaries caching across authorization
 * contexts can never serve a gated answer to a caller the gate would refuse;
 * `public` would only buy shared-gateway caching, worth nothing on a
 * single-user server.
 */
const STATIC_SURFACE_TTL_MS = 3_600_000;

export interface CreateServerOptions {
  /**
   * Aborts when this server starts to stop. Every tool call's reads stop with
   * it, so the stop does not wait out a read's 20 s deadline. `http.ts` owns
   * it.
   */
  stopping?: AbortSignal;
}

/**
 * `createMcpHandler` in `http.ts` serves a fresh instance of this server per
 * request, and the v2 SDK's wire codec does the 2026-07-28 shaping —
 * `resultType`, the `ttlMs`/`cacheScope` stamps from `cacheHints`, per-result
 * `serverInfo`, and `server/discover` itself — so these handlers describe the
 * surface once.
 */
export function createServer({ stopping }: CreateServerOptions = {}): Server {
  const server = new Server(SERVER_INFO, {
    cacheHints: {
      "prompts/list": { ttlMs: STATIC_SURFACE_TTL_MS },
      "resources/list": { ttlMs: STATIC_SURFACE_TTL_MS },
      "resources/read": { ttlMs: STATIC_SURFACE_TTL_MS },
      "resources/templates/list": { ttlMs: STATIC_SURFACE_TTL_MS },
      "server/discover": { ttlMs: STATIC_SURFACE_TTL_MS },
      "tools/list": { ttlMs: STATIC_SURFACE_TTL_MS },
    },
    capabilities: SERVER_CAPABILITIES,
    instructions: SERVER_INSTRUCTIONS,
    // Every echoed `requestState` is verified before any handler runs; a
    // forged or expired one is the SDK's frozen -32602. See confirmation.ts.
    requestState: { verify: verifyRequestState },
  });

  // The SDK's result types spell out every reserved `_meta` envelope key,
  // which the generated JSON-schema tables here cannot satisfy structurally;
  // the wire shape these serialize to is what the tests assert, so the casts
  // are confined to this seam.
  server.setRequestHandler("tools/list", async () => ({
    tools: TOOLS as unknown as ListToolsResult["tools"],
  }));
  server.setRequestHandler("tools/call", async (request, ctx) => {
    const { name, arguments: args } = request.params;
    // One signal for the call. The SDK aborts `ctx.mcpReq.signal` when the
    // client goes away, and `stopping` aborts when this server stops.
    const abort = new AbortController();
    const unlink = linkAbort(abort, ctx.mcpReq.signal, stopping);
    let result: Awaited<ReturnType<typeof callTool>>;
    try {
      result = await callTool(
        name,
        (args as Record<string, unknown>) ?? {},
        // The SDK lifts the reserved keys out of `params._meta` before a
        // handler runs; this is where it puts them.
        callingClient(ctx.mcpReq.envelope),
        { interaction: interactionFor(ctx), signal: abort.signal },
      );
    } finally {
      unlink();
    }
    if ("unknownTool" in result) {
      // The spec answers an unknown tool name with Invalid Params, not a
      // result: a host must be able to tell a mistyped name from a tool that
      // ran and failed. The text arrives as a value, never off a caught
      // exception. `String` is for the compiler: `InputRequiredResult` is a
      // loose object, so `in` cannot rule it out here.
      throw new ProtocolError(INVALID_PARAMS, String(result.unknownTool));
    }
    if (!("content" in result)) return result;
    // The result projection lives in the SDK codec; low-level tools/call
    // handlers route through it themselves. Identity for this server's
    // always-text, object-structured results.
    return server.projectCallToolResult(
      result as CallToolResult,
      TOOLS.find((tool) => tool.name === name)?.outputSchema,
    );
  });

  server.setRequestHandler("prompts/list", async () => ({
    prompts: advertisedPrompts(),
  }));
  server.setRequestHandler("prompts/get", async (request) => {
    // A prompt has no `isError` channel: a bad request is a JSON-RPC error,
    // which is what a host needs to put the missing field back in front of
    // the user. The refusal arrives as a value and becomes the SDK's typed
    // Invalid Params error — nothing here reads text off a caught exception,
    // so a genuine bug propagates instead of leaking its internals.
    const outcome = tryRenderPrompt(
      request.params.name,
      request.params.arguments,
    );
    if ("invalid" in outcome) {
      throw new ProtocolError(INVALID_PARAMS, outcome.invalid);
    }
    return {
      messages: [
        { content: { text: outcome.text, type: "text" }, role: "user" },
      ],
    };
  });

  // The skills extension's two methods. Custom (non-spec) methods take the
  // three-argument form, which validates `params` before the handler runs.
  // Both results carry their own `ttlMs`/`cacheScope`: the extension requires
  // them, and `cacheHints` above covers only the core cacheable set.
  server.setRequestHandler(
    SKILLS_LIST_METHOD,
    { params: ListSkillsRequestParamsSchema },
    async () => {
      const skill = await dialInSkill();
      return {
        cacheScope: "private",
        skills: skill === undefined ? [] : [skill.entry],
        ttlMs: STATIC_SURFACE_TTL_MS,
      };
    },
  );
  server.setRequestHandler(
    SKILLS_GET_METHOD,
    { params: GetSkillRequestParamsSchema },
    async (params) => {
      const skill = await dialInSkill();
      if (skill === undefined || skill.entry.uri !== params.uri) {
        throw new ProtocolError(
          INVALID_PARAMS,
          `No skill is served at ${params.uri}`,
        );
      }
      return {
        cacheScope: "private",
        skill: skill.entry,
        ttlMs: STATIC_SURFACE_TTL_MS,
      };
    },
  );

  server.setRequestHandler("resources/list", async () => ({
    resources: RESOURCES as unknown as ListResourcesResult["resources"],
  }));
  server.setRequestHandler("resources/templates/list", async () => ({
    resourceTemplates: RESOURCE_TEMPLATES,
  }));
  server.setRequestHandler("resources/read", async (request) => {
    const outcome = await readResource(request.params.uri);
    if ("missing" in outcome) {
      throw new ResourceNotFoundError(request.params.uri, outcome.missing);
    }
    return outcome as unknown as ReadResourceResult;
  });

  return server;
}
