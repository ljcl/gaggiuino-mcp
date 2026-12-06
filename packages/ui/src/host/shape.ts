/**
 * Small checks for a JSON document that arrived in a tool result.
 *
 * A TypeScript type proves nothing about a document at runtime. Without a
 * check, a missing number shows on screen as "NaN", and a missing object
 * throws inside render. Each check below returns the value it was given,
 * narrowed, or throws `ShapeError` with the path of the value that is wrong.
 * `readToolJson` turns that into an error the user can read.
 *
 * They are hand-written on purpose. A schema library does the same job, but it
 * brings its whole runtime into a single-file bundle that the host loads on
 * every render and that `scripts/bundle-size.ts` holds to a budget. The checks
 * an app needs fit in a few lines on top of these.
 */

/** A value in a tool result's document is not what the app expected. */
export class ShapeError extends Error {
  constructor(
    /**
     * Where the value is, such as `datapoints.pressure[3]`. The empty string
     * is the whole document.
     */
    readonly path: string,
    expected: string,
    actual: unknown,
  ) {
    super(
      `${path === "" ? "the response" : path} should be ${expected}, but it is ${describeValue(actual)}`,
    );
    this.name = "ShapeError";
  }
}

/** "missing", "null", "an array", "a string" and so on. */
function describeValue(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

/**
 * The path of a field (`key` is a string) or of an element (`key` is a
 * number) inside the value at `parent`.
 */
export function childPath(parent: string, key: number | string): string {
  if (typeof key === "number") return `${parent}[${key}]`;
  return parent === "" ? key : `${parent}.${key}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A JSON object. An array or `null` is not one. */
export function checkObject(
  value: unknown,
  path: string,
): Record<string, unknown> {
  if (isObject(value)) return value;
  throw new ShapeError(path, "an object", value);
}

export function checkArray(value: unknown, path: string): unknown[] {
  if (Array.isArray(value)) return value;
  throw new ShapeError(path, "an array", value);
}

/** A JSON number. A string of digits is not one. */
export function checkNumber(value: unknown, path: string): number {
  if (typeof value === "number") return value;
  throw new ShapeError(path, "a number", value);
}

export function checkString(value: unknown, path: string): string {
  if (typeof value === "string") return value;
  throw new ShapeError(path, "a string", value);
}
