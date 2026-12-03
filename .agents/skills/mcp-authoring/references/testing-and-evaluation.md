# Testing and Evaluation

Iterating on an MCP server means confirming that tools, resources, and prompts behave correctly and that a model can discover and use them reliably. Two loops cover this: interactive exploration to catch obvious problems fast, and automated evaluation to confirm the model-facing API stays sound across changes.

## Interactive exploration with MCP Inspector

The MCP Inspector is the standard interactive tool to connect to a server and exercise its tools, resources, and prompts by hand. Run it against a local server with `npx @modelcontextprotocol/inspector` (point it at your stdio command or HTTP URL). Use it to confirm tools list correctly, schemas render, and calls return what you expect before wiring up a host. Like any client, it must speak the protocol revision your server serves (see below).

## Programmatic / terminal testing

For repeatable checks, drive the server from a small script: list tools, call a tool, assert on the result. This is the fast inner loop and is CI-friendly.

**Use a client that speaks the revision the server serves.** The two eras work differently:

- **Revisions that open with `initialize`** (2024-11-05 to 2025-11-25): the client sends `initialize` first, and the server may hold a session.
- **2026-07-28**: there is no `initialize` and no session. Every request stands alone and carries its own protocol version, client info and client capabilities. A server that serves only this revision answers a 2025-era request with HTTP 400 and error `-32022`, and lists the versions it supports in `data.supported`.

The v1.x TypeScript SDK client (as of 1.32) speaks only the revisions that open with `initialize`, so it suits a 2025-era server and cannot test a 2026-07-28-only one.

### A 2025-era server, with the v1 SDK client

```typescript
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "test-harness", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: "node", args: ["dist/server.js"] }),
);

const { tools } = await client.listTools();
const result = await client.callTool({ name: "greet", arguments: { name: "Ada" } });
// assert on `result.content` / `result.structuredContent`
```

### A 2026-07-28 server, over plain HTTP

Each request is one POST. The body carries the envelope in `params._meta`, and the headers repeat what the body says:

```bash
curl -X POST http://localhost:8000/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: tools/call" \
  -H "Mcp-Name: greet" \
  -d '{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "greet", "arguments": {"name": "Ada"}, "_meta": {"io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": {"name": "test-harness", "version": "1.0.0"}, "io.modelcontextprotocol/clientCapabilities": {}}}}'
```

- `Mcp-Method` names the method. `Mcp-Name` carries the tool or prompt name, or the resource URI, when the body names one. A server refuses a request whose headers disagree with its body.
- `server/discover` takes the place of `initialize` as the optional first call. Its result carries the server's capabilities and instructions, and `serverInfo` in `_meta`.
- Declare client capabilities per request, in `io.modelcontextprotocol/clientCapabilities`. Test each capability-dependent path twice: once with the capability declared and once without.
- A script or test helper that builds this envelope is a small amount of code. Write one rather than skip the scripted tests.
- If the server serves only 2026-07-28, also test the refusal: send a 2025-era `initialize` and check for the 400 and `-32022`. A client that reads `data.supported` can tell its user what to upgrade.

## Writing evals

The real test of a tool is whether a cold model, given only the name, description, and schema, calls it correctly and recovers from errors. Build a small eval set: realistic user requests, the tool(s) you expect the model to call, and the expected arguments/outcome. Run it whenever you change a description or schema; descriptions are the API and regress silently. Check both directions: the model calls the right tool with the right args, and it does NOT call destructive tools when it shouldn't.

## What good looks like

- Discoverable: names and descriptions make selection obvious without trial.
- Self-describing: every field has a description; a newcomer needs no out-of-band docs.
- Complete: responses carry everything the next step needs, no forced follow-up calls.
- Graceful: errors are results with actionable messages, not crashes.
- Honest: behavior matches the annotations (a `readOnlyHint` tool truly has no effects).

## Checklist

- Exercised in Inspector.
- Scripted client test in CI, with a client that speaks the server's protocol revision.
- Eval set covering right-call and don't-call-destructive cases.
- Descriptions reviewed as API.
- Behavior matches annotations.
