import { describe, expect, it, vi } from "vitest";
import {
  PROTECTED_TOOLS,
  protectedToolNames,
  protectedToolsIn,
} from "./scopeGate";

/**
 * The write tools, written down here and nowhere else in this file.
 *
 * Deliberately a literal rather than a second derivation from the annotations:
 * the point is that adding a write tool is a *deliberate* edit in two places,
 * so a tool that quietly loses `readOnlyHint: true` cannot slip into the
 * protected set unnoticed. Same reasoning as `NON_IDEMPOTENT_TOOLS` in
 * `server.test.ts`.
 */
const WRITE_TOOLS = ["delete_profile", "select_profile", "upload_profile"];

/**
 * A tool with no annotations, planted in `TOOL_DEFINITIONS`.
 *
 * Every real tool states `readOnlyHint`, so the real tools alone cannot show
 * that the set the gate uses at runtime fails closed. A `PROTECTED_TOOLS`
 * built with `readOnlyHint === false` would give the same three names.
 */
const { PLANTED } = vi.hoisted(() => ({ PLANTED: "unannotated_tool" }));

vi.mock("../tools", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tools")>();
  return {
    ...actual,
    TOOL_DEFINITIONS: [...actual.TOOL_DEFINITIONS, { name: PLANTED }],
  };
});

function toolCall(name: string) {
  return { id: 1, jsonrpc: "2.0", method: "tools/call", params: { name } };
}

describe("PROTECTED_TOOLS", () => {
  it("is exactly the tools annotated as not read-only", () => {
    const real = [...PROTECTED_TOOLS].filter((name) => name !== PLANTED);
    expect(real.sort()).toEqual([...WRITE_TOOLS].sort());
  });

  it("protects a tool in TOOL_DEFINITIONS that states no annotations", () => {
    expect(PROTECTED_TOOLS.has(PLANTED)).toBe(true);
  });
});

describe("protectedToolNames", () => {
  // The derivation fails closed. These tools are not in TOOL_DEFINITIONS: they
  // stand for a future tool that was added with partial annotations.
  it("protects a tool that has no annotations", () => {
    const names = protectedToolNames([{ name: "new_tool" }]);
    expect([...names]).toEqual(["new_tool"]);
    expect(protectedToolsIn(toolCall("new_tool"), names)).toEqual(["new_tool"]);
  });

  it("protects a tool whose annotations omit readOnlyHint", () => {
    const names = protectedToolNames([
      { annotations: { destructiveHint: true }, name: "partial_tool" },
    ]);
    expect([...names]).toEqual(["partial_tool"]);
  });

  it("leaves out only a tool that says readOnlyHint: true", () => {
    const names = protectedToolNames([
      { annotations: { readOnlyHint: true }, name: "read_tool" },
      { annotations: { readOnlyHint: false }, name: "write_tool" },
    ]);
    expect([...names]).toEqual(["write_tool"]);
  });
});

describe("protectedToolsIn", () => {
  it("names a protected tool call", () => {
    expect(protectedToolsIn(toolCall("select_profile"))).toEqual([
      "select_profile",
    ]);
  });

  it("ignores a read-only tool call", () => {
    expect(protectedToolsIn(toolCall("get_status"))).toEqual([]);
  });

  it("ignores methods that are not tools/call", () => {
    for (const method of ["initialize", "tools/list", "prompts/get"]) {
      expect(protectedToolsIn({ id: 1, jsonrpc: "2.0", method })).toEqual([]);
    }
  });

  it("finds a write hidden in a batch of reads", () => {
    // A batch whose first entry is harmless must not buy the whole array a
    // pass — the gate reads every message, not the first one.
    expect(
      protectedToolsIn([
        toolCall("get_status"),
        toolCall("upload_profile"),
        toolCall("list_profiles"),
      ]),
    ).toEqual(["upload_profile"]);
  });

  it("names each tool once, however often the batch repeats it", () => {
    // The list goes into the 403 and its log record, and the caller chooses
    // the batch. A 1 MiB batch of one write used to log about 240 KB.
    const batch = Array.from({ length: 1000 }, (_, index) =>
      toolCall(index % 2 === 0 ? "delete_profile" : "select_profile"),
    );
    expect(protectedToolsIn(batch)).toEqual([
      "delete_profile",
      "select_profile",
    ]);
  });

  it("survives anything that is not a well-formed message", () => {
    // The body reaches this before the SDK has validated it, so every shape a
    // caller can POST has to return rather than throw.
    for (const body of [
      null,
      undefined,
      42,
      "a string",
      [],
      {},
      { method: "tools/call" },
      { method: "tools/call", params: null },
      { method: "tools/call", params: {} },
      { method: "tools/call", params: { name: 99 } },
      [null, { method: "tools/call", params: { name: "select_profile" } }],
    ]) {
      expect(() => protectedToolsIn(body)).not.toThrow();
    }
    expect(
      protectedToolsIn([
        null,
        { method: "tools/call", params: { name: "select_profile" } },
      ]),
    ).toEqual(["select_profile"]);
  });

  it("takes the protected set as a parameter, for the caller that has one", () => {
    expect(
      protectedToolsIn(toolCall("get_status"), new Set(["get_status"])),
    ).toEqual(["get_status"]);
  });
});
