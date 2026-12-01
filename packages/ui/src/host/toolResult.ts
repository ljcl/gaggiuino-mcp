import { type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ShapeError } from "./shape";

/**
 * A tool result the server deliberately flagged with `isError`.
 *
 * The message is the server's own text, which for this server is written to be
 * actionable ("the machine may be powered off…"). Surfacing it verbatim is the
 * whole point of this class — it must never be replaced with a generic string.
 */
export class ServerToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerToolError";
  }
}

/**
 * The tool succeeded but its payload was not the document the app expected.
 *
 * The server did not write this message, so it says only what the app saw: no
 * content, no JSON, or a value that is wrong at `path`.
 */
export class MalformedToolResultError extends Error {
  constructor(
    readonly toolName: string,
    detail: string,
    /** Where the document is wrong. Undefined when it was not JSON at all. */
    readonly path?: string,
  ) {
    super(
      path === undefined
        ? `${toolName} returned a response this app could not read: ${detail}`
        : `${toolName} returned a response with an unexpected shape: ${detail}`,
    );
    this.name = "MalformedToolResultError";
  }
}

/** First text block of a tool result, or `undefined` when there is none. */
export function firstTextBlock(result: CallToolResult): string | undefined {
  const text = result.content?.find((block) => block.type === "text")?.text;
  return typeof text === "string" && text.length > 0 ? text : undefined;
}

/**
 * Checks a parsed document and returns it typed. It throws `ShapeError` at the
 * first value that is wrong. Build one from the checks in `./shape`.
 */
export type ToolJsonCheck<T> = (value: unknown) => T;

/**
 * Read a tool result whose text block is a JSON document.
 *
 * `check` is required. Without it the document would reach the app with a type
 * that nothing proved, and a missing field would surface as "NaN" on screen or
 * as an exception inside render.
 *
 * @throws {ServerToolError} when the server flagged the result as an error
 * @throws {MalformedToolResultError} when the payload is missing, is not JSON,
 * or fails `check`
 */
export function readToolJson<T>(
  result: CallToolResult,
  toolName: string,
  check: ToolJsonCheck<T>,
): T {
  const text = firstTextBlock(result);

  if (result.isError) {
    throw new ServerToolError(
      text ?? `${toolName} failed, and the server gave no reason.`,
    );
  }

  if (text === undefined) {
    throw new MalformedToolResultError(toolName, "the response had no content");
  }

  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw new MalformedToolResultError(toolName, "the response was not JSON");
  }

  try {
    return check(document);
  } catch (error) {
    // Only a `ShapeError` is a verdict on the document. Anything else a check
    // throws is a bug in the check, so it propagates as it is.
    if (error instanceof ShapeError) {
      throw new MalformedToolResultError(toolName, error.message, error.path);
    }
    throw error;
  }
}

/**
 * Render any failure from a server tool call as text worth showing the user.
 *
 * `ServerToolError` passes straight through so the server keeps authorship of
 * its own diagnostics; everything else is a transport or programming failure
 * the user can only retry.
 */
export function describeToolError(error: unknown): string {
  if (error instanceof ServerToolError) return error.message;
  if (error instanceof MalformedToolResultError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
