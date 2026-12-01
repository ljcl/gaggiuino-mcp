import { readFileSync } from "node:fs";
import { type Tool } from "@modelcontextprotocol/server";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockShotData } from "./__fixtures__/api-responses";
import { createFetchHandler, type FetchHandler } from "./http";
import { setLogLevel } from "./logging";
import { type SecurityConfig } from "./mcpAuth";
import { PROTOCOL_VERSION } from "./mcpTestClient";
import { TEST_OAUTH_CONFIG } from "./oauth/__fixtures__";
import { signToken } from "./oauth/tokens";
import { advertisedPrompts } from "./prompts";
import {
  RETRYABLE_META_KEY,
  SERVER_CAPABILITIES,
  SERVER_INSTRUCTIONS,
  TOOLS,
} from "./server";
import { mockServer } from "./test-setup";
import { TOOLS_BY_NAME } from "./tools";
import { SERVER_INFO, SERVER_NAME, SERVER_VERSION } from "./version";

/**
 * The 2026-07-28 wire, driven through the real fetch handler like
 * `http.test.ts` — the routing, the security gate, and the SDK's request
 * validation are all in the loop. `http.test.ts` holds the refusal of
 * 2025-era requests; this file holds what a conformant request gets.
 *
 * The advertised tool list is asserted deep-equal to `TOOLS`, the same table
 * `tool-contract.json` pins: a host stores its permission grants against that
 * list, so any drift on the wire silently drops them.
 */

const MODERN_VERSION = PROTOCOL_VERSION;
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const META_SUBSCRIPTION_ID = "io.modelcontextprotocol/subscriptionId";

const OPEN: SecurityConfig = { allowedHosts: [], allowedOrigins: [] };

let handler: FetchHandler;

interface BodyOverrides {
  /** Replace the whole `_meta`; `null` omits it. */
  meta?: Record<string, unknown> | null;
  version?: string;
}

function modernBody(
  method: string,
  params: Record<string, unknown> = {},
  overrides: BodyOverrides = {},
): Record<string, unknown> {
  const meta =
    overrides.meta === null
      ? undefined
      : (overrides.meta ?? {
          [META_CAPABILITIES]: {},
          [META_VERSION]: overrides.version ?? MODERN_VERSION,
          "io.modelcontextprotocol/clientInfo": {
            name: "modern-test",
            version: "1.0",
          },
        });
  return {
    id: 1,
    jsonrpc: "2.0",
    method,
    params: { ...params, ...(meta ? { _meta: meta } : {}) },
  };
}

interface HeaderOverrides {
  method?: string | null;
  name?: string | null;
  version?: string | null;
}

function modernHeaders(
  method: string,
  overrides: HeaderOverrides = {},
): Record<string, string> {
  const headers: Record<string, string> = {};
  const version =
    overrides.version === null ? null : (overrides.version ?? MODERN_VERSION);
  if (version !== null) headers["mcp-protocol-version"] = version;
  const methodHeader =
    overrides.method === null ? null : (overrides.method ?? method);
  if (methodHeader !== null) headers["mcp-method"] = methodHeader;
  if (overrides.name != null) headers["mcp-name"] = overrides.name;
  return headers;
}

function post(
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return handler.fetch(
    new Request("http://localhost:8000/mcp", {
      body: JSON.stringify(body),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...headers,
      },
      method: "POST",
    }),
  );
}

/** POST one well-formed modern request. */
function call(
  method: string,
  params: Record<string, unknown> = {},
  headers: HeaderOverrides = {},
): Promise<Response> {
  return post(modernBody(method, params), modernHeaders(method, headers));
}

interface RpcError {
  code: number;
  data?: { requested?: string; supported?: string[] };
  message: string;
}

async function readError(response: Response): Promise<RpcError> {
  const body = (await response.json()) as { error: RpcError };
  return body.error;
}

async function readResult(
  response: Response,
): Promise<Record<string, unknown>> {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/json");
  const body = (await response.json()) as { result: Record<string, unknown> };
  return body.result;
}

beforeEach(() => {
  handler = createFetchHandler({ security: OPEN });
});

afterEach(async () => {
  await handler.shutdown();
});

describe("era detection", () => {
  it("serves a modern request statelessly: no initialize, no session", async () => {
    const response = await call("tools/list");
    // Nothing session-shaped leaks out: no id is minted for a request that
    // carries its own context.
    expect(response.headers.get("mcp-session-id")).toBeNull();
    const result = await readResult(response);
    expect(Array.isArray(result.tools)).toBe(true);
  });

  it("ignores a stale Mcp-Session-Id on a modern request", async () => {
    // The transport says to ignore session headers, not to 404 on them. A
    // client that stored a session id from a pre-3.x deployment must not be
    // told "session not found" and sent to re-handshake — a loop with no exit.
    const response = await post(modernBody("tools/list"), {
      ...modernHeaders("tools/list"),
      "mcp-session-id": "left-over-from-the-session-era",
    });
    expect(response.status).toBe(200);
  });

  it("names the missing envelope keys when only the header is modern", async () => {
    // A half-migrated client gets an error it can act on — the 400 names the
    // missing envelope keys — rather than the bare unsupported-version answer
    // a 2025-era request gets.
    const response = await post(
      { id: 1, jsonrpc: "2.0", method: "tools/list" },
      modernHeaders("tools/list"),
    );
    expect(response.status).toBe(400);
    const error = await readError(response);
    expect(error.code).toBe(-32602);
    expect(error.message).toContain("envelope");
  });

  it("refuses a bare server/discover (no envelope) as a 2025-era request", async () => {
    // The era is keyed on the per-request envelope, not the method name: a
    // discover with no `_meta` is not a conformant request, so it gets the
    // same -32022 an `initialize` does. A real client sends the envelope and
    // reads `supported` off that 400 body, per the transport spec.
    const response = await post({
      id: 1,
      jsonrpc: "2.0",
      method: "server/discover",
    });
    expect(response.status).toBe(400);
    const error = await readError(response);
    expect(error.code).toBe(-32022);
    expect(error.data?.supported).toEqual([MODERN_VERSION]);
  });
});

describe("request validation", () => {
  it("rejects a missing MCP-Protocol-Version header, naming it", async () => {
    // SEP-2243 requires the header on every modern request, first among the
    // standard headers. SDK 2.0.0 served a request without it, because the
    // body envelope alone classifies the era. SDK 2.4.0 still classifies on
    // the body (so a stripped header cannot change the era), then refuses to
    // serve it. Same rule as the Mcp-Method and Mcp-Name cases below.
    const response = await post(
      modernBody("tools/list"),
      modernHeaders("tools/list", { version: null }),
    );
    expect(response.status).toBe(400);
    const error = await readError(response);
    expect(error.code).toBe(-32020);
    expect(error.message).toContain("MCP-Protocol-Version");
  });

  it("rejects a header that disagrees with the body version", async () => {
    const response = await post(
      modernBody("tools/list", {}, { version: "2026-07-28" }),
      modernHeaders("tools/list", { version: "2099-01-01" }),
    );
    expect(response.status).toBe(400);
    expect((await readError(response)).code).toBe(-32020);
  });

  it("rejects an unsupported version with the list to retry from", async () => {
    // -32022 is the fall-forward signal: the client picks from `supported`
    // and re-sends.
    const response = await post(
      modernBody("tools/list", {}, { version: "2025-11-25" }),
      modernHeaders("tools/list", { version: "2025-11-25" }),
    );
    expect(response.status).toBe(400);
    const error = await readError(response);
    expect(error.code).toBe(-32022);
    // The 2025 revisions are absent from `supported`: this server does not
    // serve them at all.
    expect(error.data).toEqual({
      requested: "2025-11-25",
      supported: [MODERN_VERSION],
    });
  });

  it("rejects a missing Mcp-Method header", async () => {
    const response = await post(
      modernBody("tools/list"),
      modernHeaders("tools/list", { method: null }),
    );
    expect(response.status).toBe(400);
    expect((await readError(response)).message).toContain("Mcp-Method");
  });

  it("rejects an Mcp-Method header that disagrees with the body", async () => {
    const response = await post(
      modernBody("tools/list"),
      modernHeaders("tools/list", { method: "tools/call" }),
    );
    expect(response.status).toBe(400);
    expect((await readError(response)).message).toContain("tools/call");
  });

  it("requires Mcp-Name on tools/call", async () => {
    const response = await call("tools/call", {
      arguments: {},
      name: "get_dial_in_guidance",
    });
    expect(response.status).toBe(400);
    const error = await readError(response);
    expect(error.code).toBe(-32020);
    expect(error.message).toContain("Mcp-Name");
  });

  it("rejects an Mcp-Name that disagrees with the body", async () => {
    const response = await call(
      "tools/call",
      { arguments: {}, name: "get_dial_in_guidance" },
      { name: "get_status" },
    );
    expect(response.status).toBe(400);
    expect((await readError(response)).code).toBe(-32020);
  });

  it("rejects an Mcp-Name whose body value is missing entirely", async () => {
    // Request-shape validation answers before header comparison can: a
    // tools/call with no `params.name` is invalid params whatever the
    // headers say.
    const response = await call(
      "tools/call",
      { arguments: {} },
      { name: "get_status" },
    );
    expect(response.status).toBe(200);
    const error = await readError(response);
    expect(error.code).toBe(-32602);
    expect(error.message).toContain("name");
  });

  it("round-trips a string request id", async () => {
    const response = await post(
      { ...modernBody("tools/list"), id: "req-7" },
      modernHeaders("tools/list"),
    );
    const body = (await response.json()) as { id: string };
    expect(body.id).toBe("req-7");
  });

  it("decodes the Base64 sentinel before comparing Mcp-Name", async () => {
    // Names outside the header-safe set ride as `=?base64?...?=`; servers
    // MUST decode before comparing, or every such call would 400.
    const encoded = `=?base64?${Buffer.from("get_dial_in_guidance", "utf8").toString("base64")}?=`;
    const response = await call(
      "tools/call",
      { arguments: {}, name: "get_dial_in_guidance" },
      { name: encoded },
    );
    const result = await readResult(response);
    expect(result.isError).toBeUndefined();
  });

  it("rejects a request missing clientCapabilities", async () => {
    const response = await post(
      modernBody(
        "tools/list",
        {},
        { meta: { [META_VERSION]: MODERN_VERSION } },
      ),
      modernHeaders("tools/list"),
    );
    expect(response.status).toBe(400);
    const error = await readError(response);
    expect(error.code).toBe(-32602);
    expect(error.message).toContain(META_CAPABILITIES);
  });

  it("answers an unknown method with 404 and -32601", async () => {
    // The pair is the point: the 404 is for intermediaries, the -32601 body
    // is what tells a client this is a modern server missing the method —
    // not a legacy HTTP+SSE server missing the endpoint.
    const response = await call("logging/setLevel", { level: "debug" });
    expect(response.status).toBe(404);
    expect((await readError(response)).code).toBe(-32601);
  });

  it("answers the removed initialize-era methods the same way", async () => {
    const response = await call("ping");
    expect(response.status).toBe(404);
    expect((await readError(response)).code).toBe(-32601);
  });

  it("accepts a notification with 202 and no body", async () => {
    const body = modernBody("notifications/whatever");
    delete body.id;
    const response = await post(body, modernHeaders("notifications/whatever"));
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("rejects a null id", async () => {
    // Unlike base JSON-RPC, MCP bans null ids outright.
    const response = await post(
      { ...modernBody("tools/list"), id: null },
      modernHeaders("tools/list"),
    );
    expect(response.status).toBe(400);
    expect((await readError(response)).code).toBe(-32600);
  });

  it("rejects a body with no method", async () => {
    const response = await post(
      {
        id: 1,
        jsonrpc: "2.0",
        params: { _meta: { [META_VERSION]: MODERN_VERSION } },
      },
      modernHeaders("tools/list"),
    );
    expect(response.status).toBe(400);
    expect((await readError(response)).code).toBe(-32600);
  });
});

describe("server/discover", () => {
  it("advertises versions, capabilities and identity in one cacheable result", async () => {
    const result = await readResult(await call("server/discover"));
    expect(result.resultType).toBe("complete");
    expect(result.supportedVersions).toEqual([MODERN_VERSION]);
    expect(result.capabilities).toEqual(SERVER_CAPABILITIES);
    expect(result.ttlMs).toBeGreaterThan(0);
    expect(result.cacheScope).toBe("private");
    expect((result._meta as Record<string, unknown>)[META_SERVER_INFO]).toEqual(
      SERVER_INFO,
    );
    expect(SERVER_INFO).toMatchObject({
      name: SERVER_NAME,
      title: expect.any(String),
      version: SERVER_VERSION,
      websiteUrl: expect.stringMatching(/^https:\/\//),
    });
  });

  it("sends instructions a host with tool search can route on", async () => {
    // Under deferred tool loading these and the tool names are all a model
    // sees at session start, so they have to name the entry points and say
    // what an unreachable machine means. Hosts cut them at 2,048 characters.
    const result = await readResult(await call("server/discover"));
    const instructions = String(result.instructions);
    expect(instructions).toBe(SERVER_INSTRUCTIONS);
    expect(instructions.length).toBeLessThanOrEqual(2048);
    expect(instructions).toContain("get_latest_shot_id");
    expect(instructions).toContain("get_dial_in_guidance");
    expect(instructions).toMatch(/cannot reach the machine, stop/);
  });

  it("names only tools this server advertises in its instructions", () => {
    for (const [, name] of SERVER_INSTRUCTIONS.matchAll(
      /\b([a-z]+(?:_[a-z]+)+)\b/g,
    )) {
      expect(TOOLS_BY_NAME.has(name ?? ""), name).toBe(true);
    }
  });
});

describe("the advertised surface", () => {
  it("serves the exact tool table, unchanged by the wire", async () => {
    // `TOOLS` is the table `tool-contract.json` pins, so deep equality here
    // means the codec re-keys no host permission grant on the way out.
    const result = await readResult(await call("tools/list"));
    expect(result.tools).toEqual(TOOLS);
    expect(result.resultType).toBe("complete");
  });

  it("carries annotations and _meta across this wire path too", async () => {
    // `http.test.ts` asserts the same over its own requests; the flags are
    // what a host keys its prompts on, so they are asserted twice.
    const result = await readResult(await call("tools/list"));
    const tools = result.tools as Tool[];
    const remove = tools.find((tool) => tool.name === "delete_profile");
    expect(remove?.annotations?.destructiveHint).toBe(true);
    const removeMeta = (remove?._meta ?? {}) as Record<string, unknown>;
    expect(removeMeta["anthropic/requiresUserInteraction"]).toBe(true);
    const write = tools.find((tool) => tool.name === "select_profile");
    expect(write?.annotations?.readOnlyHint).toBe(false);
  });

  it("serves the advertised prompt list", async () => {
    const result = await readResult(await call("prompts/list"));
    expect(result.prompts).toEqual(advertisedPrompts());
  });

  it("marks every list and read result cacheable", async () => {
    // The 2026-07-28 CacheableResult contract: ttlMs and cacheScope are
    // required on exactly these five methods.
    const cacheable = [
      call("server/discover"),
      call("tools/list"),
      call("prompts/list"),
      call("resources/list"),
      call("resources/templates/list"),
    ];
    for (const pending of cacheable) {
      const result = await readResult(await pending);
      expect(result.ttlMs).toBeGreaterThan(0);
      expect(result.cacheScope).toBe("private");
    }
  });

  it("lists both resources and the profile template", async () => {
    const listed = await readResult(await call("resources/list"));
    const resources = listed.resources as Array<{ uri: string }>;
    expect(resources.map((resource) => resource.uri)).toEqual([
      "gaggiuino://profiles",
      "ui://shot-graph/app.html",
    ]);

    const templates = await readResult(await call("resources/templates/list"));
    expect(templates.resourceTemplates).toEqual([
      expect.objectContaining({ uriTemplate: "gaggiuino://profiles/{id}" }),
    ]);
  });
});

describe("tools/call", () => {
  it("runs a tool and stamps the modern result fields", async () => {
    const response = await call(
      "tools/call",
      { arguments: {}, name: "get_dial_in_guidance" },
      { name: "get_dial_in_guidance" },
    );
    const result = await readResult(response);
    expect(result.resultType).toBe("complete");
    const content = result.content as Array<{ text: string; type: string }>;
    expect(content[0]?.type).toBe("text");
    expect(content[0]?.text.length).toBeGreaterThan(100);
    expect((result._meta as Record<string, unknown>)[META_SERVER_INFO]).toEqual(
      SERVER_INFO,
    );
  });

  it("words the shot graph the same whether or not the host declares MCP Apps", async () => {
    // The envelope carries the declared UI capability, but the result must
    // not claim a render on either path until there is evidence of which
    // hosts declare it: a host that renders without declaring would otherwise
    // be told nothing was drawn.
    mockServer.use(
      http.get("http://gaggiuino.local/api/shots/1706547890", () =>
        HttpResponse.json([mockShotData]),
      ),
    );
    const params = {
      arguments: { shot_id: "1706547890" },
      name: "view_shot_graph",
    };
    const withUi = modernBody("tools/call", params, {
      meta: {
        [META_CAPABILITIES]: {
          extensions: {
            "io.modelcontextprotocol/ui": {
              mimeTypes: ["text/html;profile=mcp-app"],
            },
          },
        },
        [META_VERSION]: MODERN_VERSION,
        "io.modelcontextprotocol/clientInfo": {
          name: "apps-host",
          version: "1",
        },
      },
    });
    const texts: string[] = [];
    for (const body of [modernBody("tools/call", params), withUi]) {
      const result = await readResult(
        await post(
          body,
          modernHeaders("tools/call", { name: "view_shot_graph" }),
        ),
      );
      const content = result.content as Array<{ text: string }>;
      texts.push(content[0]?.text ?? "");
    }
    expect(texts[0]).toBe(texts[1]);
    expect(texts[0]).not.toMatch(/rendered/i);
    expect(texts[0]).toContain("attached for hosts that display MCP Apps");
  });

  it("marks a final failure in the result's _meta, beside the server info", async () => {
    // The shot-graph app reads this key to withhold a Retry that cannot work.
    // `_meta` is a field a transport or an SDK is free to drop, so it is
    // asserted on the wire, not only on `handleToolCall`'s outcome.
    mockServer.use(
      http.get("http://gaggiuino.local/api/shots/:id", () =>
        HttpResponse.json({ error: "not found" }, { status: 404 }),
      ),
    );
    const result = await readResult(
      await call(
        "tools/call",
        { arguments: { shot_id: "2" }, name: "get_previous_shot_json" },
        { name: "get_previous_shot_json" },
      ),
    );
    expect(result.isError).toBe(true);
    const meta = result._meta as Record<string, unknown>;
    expect(meta[RETRYABLE_META_KEY]).toBe(false);
    expect(meta[META_SERVER_INFO]).toEqual(SERVER_INFO);
  });

  it("names the key the shot-graph app reads", () => {
    // The app cannot import this module, so it declares the key itself. A
    // rename on one side alone would bring back the Retry that cannot work.
    const reader = readFileSync(
      new URL("../../../packages/ui/src/host/toolResult.ts", import.meta.url),
      "utf-8",
    );
    expect(reader).toContain(
      `export const RETRYABLE_META_KEY = "${RETRYABLE_META_KEY}";`,
    );
  });

  it("leaves the retry marker off every other result", async () => {
    const result = await readResult(
      await call(
        "tools/call",
        { arguments: {}, name: "get_dial_in_guidance" },
        { name: "get_dial_in_guidance" },
      ),
    );
    expect(result._meta as Record<string, unknown>).not.toHaveProperty(
      RETRYABLE_META_KEY,
    );
  });

  it("answers an unknown tool with -32602 naming it, not an isError result", async () => {
    // An unknown name is the caller's mistake, not a tool that ran and
    // failed, so it is a JSON-RPC error on the wire, as the spec directs.
    // Tool failures stay isError results.
    const response = await call(
      "tools/call",
      { arguments: {}, name: "no_such_tool" },
      { name: "no_such_tool" },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      error?: RpcError;
      result?: unknown;
    };
    expect(body.result).toBeUndefined();
    expect(body.error?.code).toBe(-32602);
    expect(body.error?.message).toContain("Unknown tool: no_such_tool");
  });
});

describe("prompts/get", () => {
  it("renders a prompt", async () => {
    const response = await call(
      "prompts/get",
      { arguments: { taste: "sour and thin" }, name: "diagnose_last_shot" },
      { name: "diagnose_last_shot" },
    );
    const result = await readResult(response);
    const messages = result.messages as Array<{
      content: { text: string };
      role: string;
    }>;
    expect(messages[0]?.role).toBe("user");
    expect(messages[0]?.content.text).toContain("sour and thin");
  });

  it("answers a missing required argument with -32602", async () => {
    // A prompt has no isError channel; the JSON-RPC error is what a host
    // needs to put the field back in front of the user.
    const response = await call(
      "prompts/get",
      { arguments: {}, name: "diagnose_last_shot" },
      { name: "diagnose_last_shot" },
    );
    expect(response.status).toBe(200);
    const error = await readError(response);
    expect(error.code).toBe(-32602);
    expect(error.message).toContain("taste");
  });

  it("answers an unknown prompt with -32602", async () => {
    const response = await call(
      "prompts/get",
      { name: "no_such_prompt" },
      { name: "no_such_prompt" },
    );
    expect(response.status).toBe(200);
    expect((await readError(response)).code).toBe(-32602);
  });
});

describe("resources/read", () => {
  it("reads the profiles document", async () => {
    const response = await call(
      "resources/read",
      { uri: "gaggiuino://profiles" },
      { name: "gaggiuino://profiles" },
    );
    const result = await readResult(response);
    const contents = result.contents as Array<{ text: string; uri: string }>;
    expect(contents[0]?.uri).toBe("gaggiuino://profiles");
    expect(contents[0]?.text.length).toBeGreaterThan(0);
    expect(result.ttlMs).toBeGreaterThan(0);
  });

  it("reads one documented profile through the template", async () => {
    const response = await call(
      "resources/read",
      { uri: "gaggiuino://profiles/londinium" },
      { name: "gaggiuino://profiles/londinium" },
    );
    const result = await readResult(response);
    const contents = result.contents as Array<{ text: string }>;
    expect(contents[0]?.text).toContain("#");
  });

  it("serves the MCP App bundle with its mime profile", async () => {
    const response = await call(
      "resources/read",
      { uri: "ui://shot-graph/app.html" },
      { name: "ui://shot-graph/app.html" },
    );
    const result = await readResult(response);
    const contents = result.contents as Array<{ mimeType: string }>;
    expect(contents[0]?.mimeType).toBe("text/html;profile=mcp-app");
  });

  it("answers an unknown resource with -32602, not the retired -32002", async () => {
    // 2026-07-28 renumbered resource-not-found onto Invalid Params and
    // forbids emitting the old code; the typed error's data echoes the uri,
    // which is how a client tells this -32602 apart from ordinary invalid
    // params.
    const response = await call(
      "resources/read",
      { uri: "gaggiuino://nope" },
      { name: "gaggiuino://nope" },
    );
    expect(response.status).toBe(200);
    const error = await readError(response);
    expect(error.code).toBe(-32602);
    expect(error.data).toEqual({ uri: "gaggiuino://nope" });
  });

  it("answers a missing profile with -32602 as well", async () => {
    const response = await call(
      "resources/read",
      { uri: "gaggiuino://profiles/never-documented" },
      { name: "gaggiuino://profiles/never-documented" },
    );
    expect(response.status).toBe(200);
    expect((await readError(response)).code).toBe(-32602);
  });
});

describe("subscriptions/listen", () => {
  it("acknowledges an empty honoured set on a stream that stays open", async () => {
    // Every list this server serves is a module-level constant — the same
    // fact behind the missing listChanged claims — so the acknowledgement
    // honours nothing: the spec has the server omit every requested type it
    // does not support. The SDK keeps the stream open for the subscription's
    // lifetime; reading the first event and cancelling models a client that
    // saw the empty set and hung up.
    const response = await call("subscriptions/listen", {
      notifications: { toolsListChanged: true },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const reader = response.body?.getReader();
    const first = await reader?.read();
    await reader?.cancel();
    const chunk = new TextDecoder().decode(first?.value);
    const ack = JSON.parse(
      chunk
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5) ?? "{}",
    ) as {
      method: string;
      params: { _meta: Record<string, unknown>; notifications: object };
    };
    expect(ack.method).toBe("notifications/subscriptions/acknowledged");
    expect(ack.params.notifications).toEqual({});
    expect(ack.params._meta[META_SUBSCRIPTION_ID]).toBe(1);
  });

  it("rejects a listen with no notification filter", async () => {
    const response = await call("subscriptions/listen");
    expect(response.status).toBe(200);
    expect((await readError(response)).code).toBe(-32602);
  });
});

describe("the security gate", () => {
  const GATED: SecurityConfig = {
    allowedHosts: [],
    allowedOrigins: [],
    oauth: TEST_OAUTH_CONFIG,
  };

  // Duplicated from `http.test.ts` on purpose, like its assertion sets: the
  // signing constants stay local to the file that mints test tokens.
  const ISSUER = "https://box.tail1234.ts.net";
  const SECRET = "s".repeat(64);

  function bearer(scope: string): Record<string, string> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const token = signToken(
      {
        aud: `${ISSUER}/mcp`,
        exp: issuedAt + 3600,
        iat: issuedAt,
        iss: ISSUER,
        jti: "id",
        scope,
        sub: "owner",
      },
      SECRET,
      "access-token",
    );
    return { authorization: `Bearer ${token}` };
  }

  beforeEach(() => {
    handler = createFetchHandler({ security: GATED });
  });

  it("401s an unauthenticated request", async () => {
    // Auth stays an HTTP status; nothing about statelessness moves the gate.
    const response = await call("tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("Bearer");
  });

  it("403s a write call on a read-only token before dispatch", async () => {
    // The scope gate runs on the parsed body before the SDK sees it.
    const response = await post(
      modernBody("tools/call", {
        arguments: { confirm_name: "x", profile_id: "x" },
        name: "delete_profile",
      }),
      {
        ...modernHeaders("tools/call", { name: "delete_profile" }),
        ...bearer("espresso:read"),
      },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      "insufficient_scope",
    );
  });

  it("serves a read on a read-only token", async () => {
    const response = await post(modernBody("tools/list"), {
      ...modernHeaders("tools/list"),
      ...bearer("espresso:read"),
    });
    expect(response.status).toBe(200);
  });
});

describe("rejection logging", () => {
  it("reports a validation refusal through the handler's onerror", async () => {
    // The same argument `security.rejected` makes: a silent 4xx leaves a
    // half-migrated client indistinguishable from an unreachable server. The
    // SDK shapes the response; the onerror wiring is what puts the refusal
    // in the operator's log.
    const records: Array<Record<string, unknown>> = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line) => {
      records.push(JSON.parse(String(line)) as Record<string, unknown>);
    });
    setLogLevel("warn");
    try {
      await post(
        modernBody("tools/list"),
        modernHeaders("tools/list", { method: "tools/call" }),
      );
    } finally {
      spy.mockRestore();
      setLogLevel("silent");
    }
    const record = records.find((entry) => entry.event === "mcp.error");
    expect(String(record?.reason)).toContain("Mcp-Method");
  });
});

describe("CORS for browser clients", () => {
  it("allows the mirrored metadata headers through the preflight", async () => {
    // A browser client must be able to send Mcp-Method and Mcp-Name, or the
    // preflight fails a request the origin allowlist was meant to permit.
    handler = createFetchHandler({
      security: { allowedHosts: [], allowedOrigins: ["https://claude.ai"] },
    });
    const response = await handler.fetch(
      new Request("http://localhost:8000/mcp", {
        headers: {
          "access-control-request-headers": "mcp-method, mcp-name",
          "access-control-request-method": "POST",
          origin: "https://claude.ai",
        },
        method: "OPTIONS",
      }),
    );
    expect(response.status).toBe(204);
    const allowed = response.headers.get("Access-Control-Allow-Headers") ?? "";
    expect(allowed).toContain("mcp-method");
    expect(allowed).toContain("mcp-name");
  });
});
