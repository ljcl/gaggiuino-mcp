import { type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";
import { checkNumber, checkObject } from "./shape";
import {
  describeToolError,
  firstTextBlock,
  isRetryable,
  MalformedToolResultError,
  RETRYABLE_META_KEY,
  readToolJson,
  ServerToolError,
} from "./toolResult";

function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ text, type: "text" }], isError };
}

describe("firstTextBlock", () => {
  it("returns the first text block", () => {
    expect(firstTextBlock(textResult("hello"))).toBe("hello");
  });

  it("skips non-text content", () => {
    const result: CallToolResult = {
      content: [
        { data: "", mimeType: "image/png", type: "image" },
        { text: "after the image", type: "text" },
      ],
    };
    expect(firstTextBlock(result)).toBe("after the image");
  });

  it("treats an empty string as no text", () => {
    expect(firstTextBlock(textResult(""))).toBeUndefined();
  });

  it("tolerates a result with no content at all", () => {
    expect(firstTextBlock({ content: [] })).toBeUndefined();
  });
});

/** Accept any document, as a check for tests that are not about the check. */
const anyDocument = (value: unknown): unknown => value;

/** A document with a required numeric `id`, checked with the shape helpers. */
function checkIdDocument(value: unknown): { id: number } {
  const document = checkObject(value, "");
  return { id: checkNumber(document.id, "id") };
}

describe("readToolJson", () => {
  it("parses the JSON payload", () => {
    expect(
      readToolJson(textResult('{"id":"42"}'), "get_shot", anyDocument),
    ).toEqual({
      id: "42",
    });
  });

  it("returns what the check returns", () => {
    expect(
      readToolJson(textResult('{"id":42}'), "get_shot", checkIdDocument),
    ).toEqual({ id: 42 });
  });

  it("surfaces the server's own message for an isError result", () => {
    const machineOff =
      "Could not reach the Gaggiuino machine at http://gaggiuino.local.";
    expect(() =>
      readToolJson(textResult(machineOff, true), "get_shot", anyDocument),
    ).toThrow(new ServerToolError(machineOff));
  });

  it("still errors when the server flags an error with no text", () => {
    expect(() =>
      readToolJson({ content: [], isError: true }, "get_shot", anyDocument),
    ).toThrowError(ServerToolError);
  });

  it("does not run the check on a server error", () => {
    // The server's text is not the document, so checking it would replace
    // the server's own diagnosis with a complaint about its shape.
    const check = vi.fn(anyDocument);
    expect(() =>
      readToolJson(textResult('{"id":"42"}', true), "get_shot", check),
    ).toThrowError(ServerToolError);
    expect(check).not.toHaveBeenCalled();
  });

  it("keeps a server error open to a retry unless the server says otherwise", () => {
    expect(serverError(textResult("machine is off", true)).retryable).toBe(
      true,
    );
  });

  it("marks a server error final when the result's _meta says so", () => {
    const error = serverError({
      ...textResult(
        "There is no shot older than #32 left on the machine.",
        true,
      ),
      _meta: { [RETRYABLE_META_KEY]: false },
    });
    expect(error.retryable).toBe(false);
    expect(error.message).toBe(
      "There is no shot older than #32 left on the machine.",
    );
  });

  it("reads only an explicit false as final", () => {
    // Anything else is not the server saying a retry is futile, so the
    // user keeps the Retry.
    for (const value of [true, "false", 0, null]) {
      const error = serverError({
        ...textResult("machine is off", true),
        _meta: { [RETRYABLE_META_KEY]: value },
      });
      expect(error.retryable).toBe(true);
    }
  });

  it("names the tool when the payload is not JSON", () => {
    expect(() =>
      readToolJson(textResult("not json"), "get_shot", anyDocument),
    ).toThrowError(MalformedToolResultError);
    expect(() =>
      readToolJson(textResult("not json"), "get_shot", anyDocument),
    ).toThrow(/get_shot/);
  });

  it("says a truncated document is not JSON", () => {
    const error = readError(textResult('{"id":"42","duration":29'));
    expect(error).toBeInstanceOf(MalformedToolResultError);
    expect(error.message).toBe(
      "get_shot returned a response this app could not read: the response was not JSON",
    );
    expect(error.path).toBeUndefined();
  });

  it("rejects a successful result with no content", () => {
    expect(() =>
      readToolJson({ content: [] }, "get_shot", anyDocument),
    ).toThrowError(MalformedToolResultError);
  });

  it("names the missing field and says the shape is unexpected", () => {
    const error = readError(textResult('{"duration":292}'));
    expect(error).toBeInstanceOf(MalformedToolResultError);
    expect(error.path).toBe("id");
    expect(error.message).toBe(
      "get_shot returned a response with an unexpected shape: id should be a number, but it is missing",
    );
  });

  it("refuses a number that arrives as a string", () => {
    const error = readError(textResult('{"id":"42"}'));
    expect(error.path).toBe("id");
    expect(error.message).toContain(
      "id should be a number, but it is a string",
    );
  });

  it("names the whole response when it is not an object", () => {
    const error = readError(textResult("null"));
    expect(error.path).toBe("");
    expect(error.message).toContain(
      "the response should be an object, but it is null",
    );
  });

  it("lets an error that is not a ShapeError through unchanged", () => {
    // A check that throws anything else has a bug. Reporting that as a bad
    // document would send the reader to the server for a fault in the app.
    const bug = new TypeError("cannot read properties of undefined");
    expect(() =>
      readToolJson(textResult("{}"), "get_shot", () => {
        throw bug;
      }),
    ).toThrow(bug);
  });
});

/** The error `readToolJson` throws for this result under `checkIdDocument`. */
function readError(result: CallToolResult): MalformedToolResultError {
  try {
    readToolJson(result, "get_shot", checkIdDocument);
  } catch (error) {
    if (error instanceof MalformedToolResultError) return error;
    throw error;
  }
  throw new Error("readToolJson accepted the document");
}

/** The error `readToolJson` throws for a result the server flagged. */
function serverError(result: CallToolResult): ServerToolError {
  try {
    readToolJson(result, "get_shot", (value) => value);
  } catch (error) {
    if (error instanceof ServerToolError) return error;
    throw error;
  }
  throw new Error("readToolJson accepted the result");
}

describe("RETRYABLE_META_KEY", () => {
  it("names the key the server writes", () => {
    // `apps/server/src/server.ts` writes this key, and this package cannot
    // import it. Each side pins the same literal in its own package's test
    // (`modern.test.ts` is the other), so a rename on one side alone fails
    // here or there and does not quietly bring back a Retry that cannot work.
    expect(RETRYABLE_META_KEY).toBe("gaggiuino/retryable");
  });
});

describe("isRetryable", () => {
  it("is false only for a server error the server marked final", () => {
    expect(isRetryable(new ServerToolError("no older shot", false))).toBe(
      false,
    );
    expect(isRetryable(new ServerToolError("machine is off"))).toBe(true);
  });

  it("leaves every failure the server did not judge open to a retry", () => {
    expect(isRetryable(new MalformedToolResultError("get_shot", "bad"))).toBe(
      true,
    );
    expect(isRetryable(new Error("MCP error -32001: Request timed out"))).toBe(
      true,
    );
    expect(isRetryable("plain string")).toBe(true);
  });
});

describe("describeToolError", () => {
  it("passes a server message through unchanged", () => {
    expect(describeToolError(new ServerToolError("machine is off"))).toBe(
      "machine is off",
    );
  });

  it("describes a malformed payload", () => {
    expect(
      describeToolError(new MalformedToolResultError("get_shot", "bad")),
    ).toContain("get_shot");
  });

  it("falls back to the message of any other error", () => {
    expect(describeToolError(new Error("socket closed"))).toBe("socket closed");
  });

  it("stringifies non-errors", () => {
    expect(describeToolError("plain string")).toBe("plain string");
  });
});
