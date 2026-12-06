import { readFileSync } from "node:fs";
import { delay, HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  mockLatestShotResponse,
  mockMachineStatus,
  mockShotData,
} from "./__fixtures__/api-responses";
import { resetClient } from "./client";
import { loadPrompts } from "./loader";
import { setLogLevel } from "./logging";
import { connectTestClient, type McpTestClient } from "./mcpTestClient";
import { callingClient, TOOLS } from "./server";
import { mockServer } from "./test-setup";
import {
  normalizeToolContract,
  serializeToolContract,
  TOOL_CONTRACT_PATH,
} from "./toolContract";
import { TOOLS_BY_NAME } from "./tools";
import { SERVER_INFO, SERVER_NAME, SERVER_VERSION } from "./version";

/**
 * These tests drive the server over the wire — real 2026-07-28 `Request`s
 * through the fetch handler — rather than calling handlers directly, so the
 * SDK's codec and everything it serializes participate. The wire's own rules
 * (envelope, headers, cache stamps) live in `modern.test.ts`.
 */
let client: McpTestClient;
let close: () => Promise<void>;

async function connect(): Promise<void> {
  client = await connectTestClient("test-client");
  close = client.close;
}

/**
 * `Client.callTool` and `Client.readResource` return unions that include shapes
 * this server never produces (the legacy `toolResult` arm, binary resource
 * contents). These narrow once so the assertions below stay readable.
 */
interface ToolCallOutcome {
  content?: Array<{ text?: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

async function call(
  name: string,
  args?: Record<string, unknown>,
): Promise<ToolCallOutcome> {
  const result = await client.callTool({ arguments: args, name });
  return result as ToolCallOutcome;
}

function textOf(result: ToolCallOutcome): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

/** The slice of JSON Schema these assertions poke at. */
interface JsonSchemaNode {
  description?: string;
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  type?: string;
}

function asNode(schema: unknown): JsonSchemaNode {
  return (schema ?? {}) as JsonSchemaNode;
}

async function toolNamed(name: string) {
  const { tools } = await client.listTools();
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Tool not advertised: ${name}`);
  return tool;
}

function firstContent(result: { contents: unknown[] }): {
  _meta?: Record<string, unknown>;
  mimeType?: string;
  text?: string;
} {
  return result.contents[0] as {
    _meta?: Record<string, unknown>;
    mimeType?: string;
    text?: string;
  };
}

beforeEach(async () => {
  resetClient({ initialDelayMs: 1 });
  mockServer.use(
    http.get("http://gaggiuino.local/api/system/status", () =>
      HttpResponse.json([mockMachineStatus]),
    ),
    http.get("http://gaggiuino.local/api/shots/latest", () =>
      HttpResponse.json([mockLatestShotResponse]),
    ),
    http.get("http://gaggiuino.local/api/shots/1706547890", () =>
      HttpResponse.json([mockShotData]),
    ),
  );
  await connect();
});

afterEach(async () => {
  await close();
});

describe("tool call logging", () => {
  // Some tests shorten the client's timeouts. Later tests get the defaults.
  afterEach(() => {
    resetClient();
  });

  /**
   * Tool failures come back as `isError` results — right for the model,
   * invisible to the operator unless logged. These capture the real sink, so
   * the default `console.error` path is in the loop rather than an injected
   * stub.
   */
  function captureLogs() {
    const records: Array<Record<string, unknown>> = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line) => {
      records.push(JSON.parse(String(line)));
    });
    setLogLevel("info");
    return {
      records,
      restore: () => {
        spy.mockRestore();
        setLogLevel("silent");
      },
    };
  }

  it("logs a successful call with its name, duration and outcome", async () => {
    const { records, restore } = captureLogs();
    try {
      await call("get_status");
    } finally {
      restore();
    }
    const entry = records.find((record) => record.event === "tool.call");
    expect(entry).toMatchObject({ outcome: "ok", tool: "get_status" });
    expect(typeof entry?.durationMs).toBe("number");
  });

  it("names the host that sent the call, from its request envelope", async () => {
    // There is no `initialize` to remember a client from, so the envelope's
    // clientInfo on each call is the only place the host is named.
    const { records, restore } = captureLogs();
    try {
      await call("get_status");
    } finally {
      restore();
    }
    expect(
      records.find((record) => record.event === "tool.call"),
    ).toMatchObject({ client: "test-client", clientVersion: "1.0" });
  });

  it("reads a client from the envelope, and nothing from a malformed one", () => {
    const key = "io.modelcontextprotocol/clientInfo";
    expect(
      callingClient({ [key]: { name: "claude-ai", version: "2" } }),
    ).toEqual({ name: "claude-ai", version: "2" });
    // The client's own claim, so a bad one is dropped rather than trusted.
    expect(callingClient({ [key]: { name: 7, version: null } })).toEqual({
      name: undefined,
      version: undefined,
    });
    expect(callingClient({ [key]: "claude-ai" })).toEqual({});
    expect(callingClient({})).toEqual({});
    expect(callingClient(undefined)).toEqual({});
  });

  it("logs a failed call with the reason the model was given", async () => {
    mockServer.use(
      http.get("http://gaggiuino.local/api/system/status", () =>
        HttpResponse.error(),
      ),
    );
    const { records, restore } = captureLogs();
    try {
      await call("get_status");
    } finally {
      restore();
    }
    const entry = records.find((record) => record.event === "tool.call");
    expect(entry).toMatchObject({ outcome: "error", tool: "get_status" });
    // The server writes these to be actionable; a bare "error" would throw
    // away the one useful part.
    expect(String(entry?.reason)).toContain("gaggiuino.local");
  });

  it("logs why an unreachable machine could not be reached, and keeps it from the model", async () => {
    // The model's text is the same for a timeout, a refused connection and a
    // name that did not resolve on an IP address. The operator needs to know
    // which one it was, and how many attempts it took.
    mockServer.use(
      http.get("http://gaggiuino.local/api/system/status", async () => {
        await delay(200);
        return HttpResponse.json([mockMachineStatus]);
      }),
    );
    resetClient({ initialDelayMs: 1, maxRetries: 2, timeoutMs: 20 });
    const { records, restore } = captureLogs();
    let result: ToolCallOutcome;
    try {
      result = await call("get_status");
    } finally {
      restore();
    }
    expect(
      records.find((record) => record.event === "tool.call"),
    ).toMatchObject({
      attempts: 2,
      outcome: "error",
      upstreamReason: "no complete response within 20 ms",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).not.toContain("no complete response");
  });

  it("logs the network error when a tool answers anyway from the documentation", async () => {
    // list_profiles and get_profile_info fall back to the bundled
    // documentation, so the call succeeds. Without the fields, a name that
    // did not resolve wrote a bare "ok", the same record as a timeout.
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.reject(
        Object.assign(new TypeError("getaddrinfo ENOTFOUND gaggiuino.local"), {
          code: "ENOTFOUND",
        }),
      ),
    );
    resetClient({ initialDelayMs: 1, maxRetries: 2 });
    const { records, restore } = captureLogs();
    try {
      await call("list_profiles");
      await call("get_profile_info", { profile_id: "zer0" });
    } finally {
      restore();
      vi.restoreAllMocks();
    }
    const calls = records.filter((record) => record.event === "tool.call");
    // The second call comes right after the first was unreachable, so it
    // makes one attempt, not the whole ladder.
    expect(calls.map((entry) => entry.attempts)).toEqual([2, 1]);
    for (const entry of calls) {
      expect(entry).toMatchObject({
        outcome: "ok",
        upstreamReason: "getaddrinfo ENOTFOUND gaggiuino.local",
      });
    }
  });

  it("logs no upstream fields for a failure the machine answered", async () => {
    mockServer.use(
      http.get("http://gaggiuino.local/api/shots/404404", () =>
        HttpResponse.json({ error: "no" }, { status: 404 }),
      ),
    );
    const { records, restore } = captureLogs();
    try {
      await call("get_shot_data", { shot_id: "404404" });
    } finally {
      restore();
    }
    const entry = records.find((record) => record.event === "tool.call");
    expect(entry).toMatchObject({ outcome: "error" });
    expect(entry).not.toHaveProperty("upstreamReason");
    expect(entry).not.toHaveProperty("attempts");
  });

  it("logs an invalid-argument call as an error outcome", async () => {
    const { records, restore } = captureLogs();
    try {
      await call("get_shot_data", {});
    } finally {
      restore();
    }
    expect(
      records.find((record) => record.event === "tool.call"),
    ).toMatchObject({ outcome: "error", tool: "get_shot_data" });
  });

  it("logs an unknown tool at warn, as one tool.call record and no tool.error", async () => {
    // A caller's mistake is not this server's bug, so it must not reach the
    // error level an operator alerts on. It is still one record, so "every
    // call is one record" holds for a refused call too.
    const { records, restore } = captureLogs();
    try {
      await client.send("tools/call", { arguments: {}, name: "no_such_tool" });
    } finally {
      restore();
    }
    expect(records.filter((record) => record.event === "tool.call")).toEqual([
      expect.objectContaining({
        client: "test-client",
        level: "warn",
        outcome: "unknown_tool",
        reason: expect.stringContaining("Unknown tool: no_such_tool"),
        tool: "no_such_tool",
      }),
    ]);
    expect(records.some((record) => record.level === "error")).toBe(false);
  });

  it("logs a genuine bug at error level with the stack, and still answers", async () => {
    // Expected failures are results; anything else is a bug, and the model
    // result cannot carry a stack — the log is the only place it survives.
    // No shipped tool throws on demand, so one is planted in the registry
    // `handleToolCall` dispatches from.
    TOOLS_BY_NAME.set("planted_bug", {
      annotations: { openWorldHint: false, readOnlyHint: true },
      description: "test-only",
      handler: () => {
        throw new Error("planted bug");
      },
      inputSchema: z.object({}),
      name: "planted_bug",
      title: "Planted bug",
    });
    const { records, restore } = captureLogs();
    try {
      const result = await call("planted_bug");
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("planted bug");
    } finally {
      restore();
      TOOLS_BY_NAME.delete("planted_bug");
    }
    const entry = records.find((record) => record.event === "tool.error");
    expect(entry).toMatchObject({ reason: "planted bug", tool: "planted_bug" });
    expect(String(entry?.stack)).toContain("planted bug");
  });

  it("survives a bug that throws something that is not an Error", async () => {
    // `throw "string"` has no message and no stack; the log and the result
    // must not crash on the shape of what a broken handler hurled.
    TOOLS_BY_NAME.set("planted_string_bug", {
      annotations: { openWorldHint: false, readOnlyHint: true },
      description: "test-only",
      handler: () => {
        throw "planted string";
      },
      inputSchema: z.object({}),
      name: "planted_string_bug",
      title: "Planted string bug",
    });
    const { records, restore } = captureLogs();
    try {
      const result = await call("planted_string_bug");
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("planted string");
    } finally {
      restore();
      TOOLS_BY_NAME.delete("planted_string_bug");
    }
    expect(
      records.find((record) => record.event === "tool.error"),
    ).toMatchObject({ reason: "planted string" });
  });

  it("answers an output that breaks its own schema as a bug, not as -32602", async () => {
    // The handler ran and returned the wrong shape. That is this server's
    // mistake, so it must not come back as Invalid Params, which blames the
    // caller. SDK 2.4's own McpServer answers it the same way.
    TOOLS_BY_NAME.set("planted_schema_bug", {
      annotations: { openWorldHint: false, readOnlyHint: true },
      description: "test-only",
      handler: async () => ({ structured: { count: "three" }, text: "3" }),
      inputSchema: z.object({}),
      name: "planted_schema_bug",
      outputSchema: z.object({ count: z.number() }),
      title: "Planted schema bug",
    });
    const { records, restore } = captureLogs();
    try {
      const result = await call("planted_schema_bug");
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(textOf(result)).toMatch(/^Tool error: .*count/s);
    } finally {
      restore();
      TOOLS_BY_NAME.delete("planted_schema_bug");
    }
    const entry = records.find((record) => record.event === "tool.error");
    expect(entry).toMatchObject({ tool: "planted_schema_bug" });
    expect(entry?.stack).toEqual(expect.any(String));
  });
});

describe("server/discover", () => {
  it("advertises the released version, not a hardcoded one", async () => {
    // Read back off the client, so this asserts what actually crossed the
    // wire rather than what the constant says.
    expect(client.getServerVersion()).toEqual(SERVER_INFO);
    expect(client.getServerVersion()).toMatchObject({
      name: SERVER_NAME,
      version: SERVER_VERSION,
    });
  });
});

describe("ListTools", () => {
  it("advertises every tool over the protocol", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(
      TOOLS.map((tool) => tool.name),
    );
  });

  /**
   * The tools that change the machine, named here rather than derived from the
   * annotations they are being checked against. A new write tool has to be
   * added to this list deliberately; a read tool that quietly loses
   * `readOnlyHint` fails instead of redefining what the test asserts.
   */
  const WRITE_TOOLS = new Set([
    "delete_profile",
    "select_profile",
    "upload_profile",
  ]);

  /**
   * Writes that are not safe to repeat, named the same way and for the same
   * reason. `POST /api/profile` mints a fresh id on every call, so a retried
   * upload leaves a duplicate profile behind — and `idempotentHint` is the flag
   * a host keys an automatic retry on.
   *
   * `delete_profile` is absent because it declares no `idempotentHint` at all:
   * whether deleting twice is safe depends on whether ids are reused after a
   * delete, which the machine's documentation does not say. See
   * `IDEMPOTENCE_UNSTATED` below — absent and `false` are different claims.
   */
  const NON_IDEMPOTENT_TOOLS = new Set(["upload_profile"]);

  /**
   * Tools that deliberately state no `idempotentHint`, because nobody has
   * established the answer against hardware. Named rather than derived so a
   * tool cannot lose the hint by accident and pass.
   */
  const IDEMPOTENCE_UNSTATED = new Set(["delete_profile"]);

  /**
   * Tools that destroy something. A create is additive and a selection replaces
   * a selection, so neither of the other two writes qualifies. Named rather than
   * derived for the same reason as the sets above: a new tool must claim this
   * deliberately, and a tool that quietly gains it fails here.
   */
  const DESTRUCTIVE_TOOLS = new Set(["delete_profile"]);

  it("gives every tool a title and honest annotations", async () => {
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.title, `${tool.name} title`).toBeTruthy();
      expect(tool.description, `${tool.name} description`).toBeTruthy();
      expect(tool.annotations, `${tool.name} annotations`).toBeDefined();
      expect(tool.annotations?.readOnlyHint, `${tool.name} readOnly`).toBe(
        !WRITE_TOOLS.has(tool.name),
      );
      // Only `delete_profile`. Selecting a profile replaces a selection rather
      // than destroying anything, and uploading one is additive — REST offers no
      // verb that overwrites. Deleting one is the exception, and there is no
      // restore path, so the flag is literal rather than cautious.
      expect(
        tool.annotations?.destructiveHint,
        `${tool.name} destructive`,
      ).toBe(DESTRUCTIVE_TOOLS.has(tool.name));
      // Three states, not two: true, false, and deliberately unstated. Absent
      // means nobody has established the answer against hardware, which is a
      // different claim from "this is not idempotent".
      if (IDEMPOTENCE_UNSTATED.has(tool.name)) {
        expect(
          tool.annotations?.idempotentHint,
          `${tool.name} idempotent`,
        ).toBeUndefined();
      } else {
        expect(
          tool.annotations?.idempotentHint,
          `${tool.name} idempotent`,
        ).toBe(!NON_IDEMPOTENT_TOOLS.has(tool.name));
      }
      expect(
        typeof tool.annotations?.openWorldHint,
        `${tool.name} openWorld`,
      ).toBe("boolean");
    }
  });

  it("advertises the machine write as a write", async () => {
    // A write tool arriving without readOnlyHint: false is read by the host as
    // just another read, which is how a machine gets changed with no prompt.
    const tool = await toolNamed("select_profile");
    expect(tool.annotations?.readOnlyHint).toBe(false);
    expect(tool.annotations?.openWorldHint).toBe(true);
    expect(tool.description).toContain("confirm the profile with the user");
  });

  it("advertises the profile upload as a write that must not be repeated", async () => {
    // The pair matters more than either flag alone: readOnlyHint is what gets
    // the user asked, idempotentHint: false is what stops a host retrying a
    // call that may already have created a profile.
    const tool = await toolNamed("upload_profile");
    expect(tool.annotations?.readOnlyHint).toBe(false);
    expect(tool.annotations?.idempotentHint).toBe(false);
    expect(tool.description).toContain("get an explicit yes");
  });

  it("marks machine reads open-world and bundled-data reads closed-world", async () => {
    const { tools } = await client.listTools();
    const openWorld = new Map(
      tools.map((tool) => [tool.name, tool.annotations?.openWorldHint]),
    );
    expect(openWorld.get("get_status")).toBe(true);
    expect(openWorld.get("get_shot_data")).toBe(true);
    // list_profiles reads the machine's own inventory, so closed-world
    // would be a lie even though it can fall back to bundled documentation.
    expect(openWorld.get("list_profiles")).toBe(true);
    expect(openWorld.get("get_machine_settings")).toBe(true);
    expect(openWorld.get("get_maintenance_status")).toBe(true);
    expect(openWorld.get("get_dial_in_guidance")).toBe(false);
  });

  it("derives input schemas from the zod schemas the dispatcher enforces", async () => {
    const shotTool = await toolNamed("get_shot_data");
    expect(shotTool.inputSchema.type).toBe("object");
    expect(shotTool.inputSchema.required).toEqual(["shot_id"]);
    // The field description steers a cold model to the id source.
    const properties = asNode(shotTool.inputSchema).properties ?? {};
    expect(properties.shot_id?.description).toContain("get_latest_shot_id");
  });

  it("advertises an object output schema on the data tools", async () => {
    const { tools } = await client.listTools();
    const withOutput = tools
      .filter((tool) => tool.outputSchema !== undefined)
      .map((tool) => tool.name);
    expect(withOutput).toEqual([
      "get_status",
      "get_latest_shot_id",
      "list_recent_shots",
      "get_shot_data",
      "list_profiles",
      "get_profile_info",
      "get_maintenance_status",
      "upload_profile",
    ]);
    for (const tool of tools) {
      if (tool.outputSchema) expect(tool.outputSchema.type).toBe("object");
    }
  });

  it("describes the unit of every numeric field in the shot summary schema", async () => {
    const shotTool = await toolNamed("get_shot_data");
    const metrics = asNode(
      asNode(shotTool.outputSchema).properties?.outcomeMetrics,
    );
    const fields = metrics.properties ?? {};
    expect(Object.keys(fields).length).toBeGreaterThan(0);
    for (const [field, schema] of Object.entries(fields)) {
      expect(schema.description, `${field} description`).toBeTruthy();
    }
    expect(fields.peakPressureBar?.description).toContain("bar");
    expect(fields.totalDurationSec?.description).toContain("seconds");
  });

  it("keeps the shot-graph app wiring on the tools that render it", async () => {
    const { tools } = await client.listTools();
    const graphTool = tools.find((tool) => tool.name === "view_shot_graph");
    expect(graphTool?._meta).toEqual({
      ui: { resourceUri: "ui://shot-graph/app.html" },
    });
    const jsonTool = tools.find((tool) => tool.name === "get_shot_raw_json");
    expect(jsonTool?._meta).toStrictEqual({
      ui: { resourceUri: "ui://shot-graph/app.html", visibility: ["app"] },
    });
  });
});

/**
 * Permission grants are keyed to the advertised tool surface, so a redeploy
 * that changes it drops the grant and puts the user back on a prompt for every
 * call. See `toolContract.ts` for why that is worth a committed artifact.
 */
describe("the advertised contract", () => {
  /**
   * The tools allowed to set `_meta["anthropic/requiresUserInteraction"]`.
   *
   * The flag defeats "don't ask again" in every mode, so it is confined to
   * `delete_profile`: it does not read, and an unsuppressable prompt is the
   * point. Everywhere else the prohibition holds.
   */
  const ALWAYS_PROMPT_TOOLS = new Set(["delete_profile"]);

  it("matches the committed tool contract", async () => {
    // Regenerate with `bun run generate-tool-contract` when the change is
    // intended — and read the diff, because it is the list of grants every
    // existing installation is about to lose.
    const { tools } = await client.listTools();
    const committed: unknown = JSON.parse(
      readFileSync(TOOL_CONTRACT_PATH, "utf-8"),
    );
    expect(committed).toEqual(normalizeToolContract(tools));
  });

  it("keeps the committed contract byte-identical to the generator", async () => {
    // Semantically right but textually different means the file was hand-edited
    // rather than regenerated, which is how a contract stops being a record of
    // anything.
    const { tools } = await client.listTools();
    expect(readFileSync(TOOL_CONTRACT_PATH, "utf-8")).toBe(
      serializeToolContract(tools),
    );
  });

  it("asks only the destructive tool to prompt on every call", async () => {
    // A tool whose `_meta` carries this flag falls through to the permission
    // prompt in every mode, the host offers no "don't ask again", and an
    // existing allow rule does not skip it.
    //
    // That is a cost for a tool that reads and the entire point for one that
    // deletes, so this is a set rather than a prohibition — and the set is
    // written out rather than derived from `destructiveHint`, because a tool
    // picking the flag up silently is exactly the regression worth catching.
    const { tools } = await client.listTools();
    for (const tool of tools) {
      const meta = (tool._meta ?? {}) as Record<string, unknown>;
      expect(
        meta["anthropic/requiresUserInteraction"],
        `${tool.name} requiresUserInteraction`,
      ).toBe(ALWAYS_PROMPT_TOOLS.has(tool.name) ? true : undefined);
    }
  });

  it("promises no list that can change under a host", async () => {
    // `listChanged` is the server telling a host "re-fetch this list when I say
    // so", and a re-fetch is what re-keys the cached tools a grant is stored
    // against. Every list here is a module-level constant, so claiming it would
    // be a lie as well as an invitation to invalidate the user's permissions.
    const capabilities = client.getServerCapabilities() as {
      prompts?: { listChanged?: boolean };
      resources?: { listChanged?: boolean; subscribe?: boolean };
      tools?: { listChanged?: boolean };
    };
    expect(capabilities?.tools?.listChanged).toBeUndefined();
    expect(capabilities?.prompts?.listChanged).toBeUndefined();
    expect(capabilities?.resources?.listChanged).toBeUndefined();
    // Subscriptions are the same bargain for resources, and are equally unclaimed.
    expect(capabilities?.resources?.subscribe).toBeUndefined();
  });

  it("serves the same list on every call", async () => {
    const first = await client.listTools();
    const second = await client.listTools();
    expect(second).toEqual(first);
  });
});

describe("CallTool", () => {
  it("returns text and schema-valid structured content together", async () => {
    const result = await call("get_status");
    expect(textOf(result)).toContain("Gaggiuino Machine Status");
    expect(result.structuredContent).toMatchObject({ temperatureC: 91 });
    expect(result.isError).toBeFalsy();
  });

  it("validates the shot summary against the advertised output schema", async () => {
    const result = await call("get_shot_data", { shot_id: "1706547890" });
    expect(result.structuredContent).toMatchObject({
      outcomeMetrics: { shotId: "1706547890" },
    });
  });

  it("returns an isError result for invalid arguments", async () => {
    const result = await call("get_shot_data", {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("shot_id");
  });

  it("returns an isError result when the machine cannot be reached", async () => {
    mockServer.use(
      http.get("http://gaggiuino.local/api/system/status", () =>
        HttpResponse.error(),
      ),
    );
    const result = await call("get_status");
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Could not reach the Gaggiuino machine");
  });

  it("returns an isError result for a shot that does not exist", async () => {
    mockServer.use(
      http.get("http://gaggiuino.local/api/shots/404404", () =>
        HttpResponse.json({ error: "no" }, { status: 404 }),
      ),
    );
    const result = await call("get_shot_data", { shot_id: "404404" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("No shot with id '404404'");
  });

  it("returns an isError result for a malformed upstream payload", async () => {
    mockServer.use(
      http.get("http://gaggiuino.local/api/shots/1706547890", () =>
        HttpResponse.json([]),
      ),
    );
    const result = await call("get_shot_data", { shot_id: "1706547890" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("could not understand");
  });

  it("answers an unknown tool with -32602 naming it, not an isError result", async () => {
    // The caller's mistake, not a tool that ran and failed. The spec answers
    // it with Invalid Params, and that is what lets a host tell the two apart.
    const response = await client.send("tools/call", {
      arguments: {},
      name: "no_such_tool",
    });
    expect(response.result).toBeUndefined();
    expect(response.error?.code).toBe(-32602);
    expect(response.error?.message).toContain("Unknown tool: no_such_tool");
  });
});

describe("Prompts", () => {
  async function promptText(
    name: string,
    args?: Record<string, string>,
  ): Promise<string> {
    const result = await client.getPrompt({ arguments: args, name });
    const [message] = result.messages;
    expect(message?.role).toBe("user");
    return message?.content.type === "text" ? message.content.text : "";
  }

  it("advertises every prompt with a title and a description", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toEqual([
      "espresso_shot_analyst",
      "dial_in_new_bag",
      "diagnose_last_shot",
      "choose_profile",
    ]);
    for (const prompt of prompts) {
      expect(prompt.title, prompt.name).toBeTruthy();
      expect(prompt.description, prompt.name).toBeTruthy();
    }
  });

  it("takes the dial-in prompt's description from the loaded template", async () => {
    // The description comes from the loaded template so a prompts.local.yaml
    // override the loader honours everywhere else is not invisible on the one
    // surface a host shows the user.
    const { prompts } = await client.listPrompts();
    const advertised = prompts.find(
      (prompt) => prompt.name === "espresso_shot_analyst",
    );
    expect(advertised?.description).toBe(
      loadPrompts().espresso_shot_analyst?.description,
    );
  });

  it("derives advertised arguments from the schema that enforces them", async () => {
    const { prompts } = await client.listPrompts();
    const byName = new Map(prompts.map((prompt) => [prompt.name, prompt]));
    // A prompt taking no arguments omits the key rather than advertising [].
    expect(byName.get("espresso_shot_analyst")?.arguments).toBeUndefined();

    // The exact order, not a sorted copy: a host that binds arguments
    // positionally gives the first token to the first argument advertised, so
    // a required argument listed last cannot be supplied that way at all.
    const order = (name: string) =>
      (byName.get(name)?.arguments ?? []).map((arg) => [
        arg.name,
        arg.required,
      ]);
    expect(order("dial_in_new_bag")).toEqual([
      ["bean", true],
      ["dose_g", false],
      ["roast_level", false],
      ["target", false],
    ]);
    expect(order("diagnose_last_shot")).toEqual([
      ["taste", true],
      ["changed", false],
    ]);
    expect(order("choose_profile")).toEqual([
      ["roast_level", true],
      ["drink", false],
      ["notes", false],
    ]);
    for (const prompt of prompts) {
      for (const arg of prompt.arguments ?? []) {
        expect(arg.description, `${prompt.name}.${arg.name}`).toBeTruthy();
      }
    }
  });

  it("serves a single positional token to the required argument", async () => {
    // What `/choose_profile light` does on a host that binds space-separated
    // tokens in advertised order. Before the order was pinned, the token went
    // to `drink` and the request failed with "roast_level: missing".
    const { prompts } = await client.listPrompts();
    for (const [name, token] of [
      ["choose_profile", "light"],
      ["diagnose_last_shot", "sour"],
      ["dial_in_new_bag", "Ethiopia Guji"],
    ] as const) {
      const [first] =
        prompts.find((prompt) => prompt.name === name)?.arguments ?? [];
      expect(first?.required, name).toBe(true);
      const text = await promptText(name, { [String(first?.name)]: token });
      expect(text, name).toContain(token);
    }
  });

  it("renders the dial-in prompt with the profile list interpolated", async () => {
    const text = await promptText("espresso_shot_analyst");
    expect(text).toContain("Available Profiles");
    expect(text).not.toContain("{profiles_text}");
  });

  it("serves the same guidance from the prompt and the tool", async () => {
    // Both surfaces interpolated the same template independently, in two
    // files, with the same pair of replacements — so a placeholder added to the
    // YAML would be substituted on one and left raw on the other.
    const fromPrompt = await promptText("espresso_shot_analyst");
    const fromTool = textOf(await call("get_dial_in_guidance"));
    expect(fromTool).toBe(fromPrompt);
  });

  it("interpolates the arguments a workflow prompt was given", async () => {
    const text = await promptText("dial_in_new_bag", {
      bean: "Coffee Supreme, Ethiopia Guji",
      dose_g: "18",
      roast_level: "light",
      target: "bright and tea-like",
    });
    expect(text).toContain("- Bean: Coffee Supreme, Ethiopia Guji");
    expect(text).toContain("- Dose: 18 g");
    expect(text).toContain("- Roast level: light");
    expect(text).toContain("get_dial_in_guidance");
    expect(text).not.toMatch(/\{[a-z_]+\}/);
  });

  it("tells the model what to do about an argument left blank", async () => {
    // Three shapes of "the user did not fill this in", which a host's form field
    // produces interchangeably: sent empty, sent whitespace, not sent at all.
    // Dropping the line entirely would leave the model free to invent a dose;
    // the fallback points it at the tool that actually knows.
    const text = await promptText("dial_in_new_bag", {
      bean: "some coffee",
      dose_g: "",
      target: "   ",
    });
    expect(text).toContain("- Dose: not stated");
    expect(text).toContain("recommended dose");
    expect(text).toContain("- What I want in the cup: not stated");
    expect(text).toContain("- Roast level: not stated");
  });

  it("rejects a workflow prompt missing a required argument", async () => {
    await expect(
      client.getPrompt({ name: "diagnose_last_shot" }),
    ).rejects.toThrow(/taste: missing/);
  });

  it("treats a blank required argument as missing", async () => {
    // Hosts render prompt arguments as form fields, and an untouched field
    // arrives as "" rather than not arriving at all.
    await expect(
      client.getPrompt({
        arguments: { taste: "   " },
        name: "diagnose_last_shot",
      }),
    ).rejects.toThrow(/taste: missing/);
  });

  it("errors on an unknown prompt", async () => {
    await expect(client.getPrompt({ name: "nope" })).rejects.toThrow(
      "Unknown prompt: nope",
    );
  });
});

describe("Resources", () => {
  it("lists the profile text and the shot-graph app", async () => {
    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri)).toEqual([
      "gaggiuino://profiles",
      "ui://shot-graph/app.html",
    ]);
    // A resource a host lists without a description is a bare URI the model has
    // to guess the contents of — the same reasoning that gives every tool one.
    for (const resource of resources) {
      expect(resource.description, resource.uri).toBeTruthy();
    }
  });

  it("reads the profile list as plain text", async () => {
    const result = await client.readResource({ uri: "gaggiuino://profiles" });
    expect(firstContent(result).mimeType).toBe("text/plain");
    expect(firstContent(result).text).toContain("Available Profiles");
  });

  it("advertises the profile template so the by-id read path is discoverable", async () => {
    // Declaring the resources capability commits the server to answering this.
    // A host that treats a JSON-RPC error mid-discovery as a failed refresh
    // abandons the tool list along with it.
    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((template) => template.uriTemplate)).toEqual([
      "gaggiuino://profiles/{id}",
    ]);
  });

  it("reads a single profile by uri", async () => {
    const result = await client.readResource({
      uri: "gaggiuino://profiles/zer0",
    });
    expect(firstContent(result).text).toContain("Zer0");
  });

  it("errors on an unknown profile uri", async () => {
    await expect(
      client.readResource({ uri: "gaggiuino://profiles/nope" }),
    ).rejects.toThrow("Profile not found: nope");
  });

  it("reads the shot-graph app html", async () => {
    const result = await client.readResource({
      uri: "ui://shot-graph/app.html",
    });
    const content = firstContent(result);
    expect(content.mimeType).toBe("text/html;profile=mcp-app");
    expect(content.text).toContain("<html");
    expect(content._meta).toEqual({ ui: { prefersBorder: false } });
  });

  it("errors on an unknown resource uri", async () => {
    await expect(
      client.readResource({ uri: "gaggiuino://nope" }),
    ).rejects.toThrow("Unknown resource: gaggiuino://nope");
  });
});
