/**
 * The command line of `bun run shots`, parsed. A module of its own, with no
 * Playwright and no side effects, so `story-shots.test.ts` can import it and
 * check the values a parse returns. The process tests in that file still pin
 * what only a real run shows: the message, the exit status, no stack trace.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.dirname(
  path.dirname(fileURLToPath(import.meta.url)),
);

export interface Options {
  storyIds: string[];
  width: number;
  height: number;
  outDir: string;
  /** Existing Storybook origin to shoot against; omitted = static build. */
  url?: string;
  /** Extra Storybook globals, e.g. "hostTheme:claude". */
  globals: string[];
  /** CSS selector to hover before the shot (chart tooltips, hover states). */
  hover?: string;
  /** Where in the hovered element to point, as {x,y} fractions of its box. */
  hoverAt: { x: number; y: number };
  /** Settle time after load, for chart mount + ResponsiveContainer resize. */
  waitMs: number;
  list: boolean;
  rebuild: boolean;
}

export const USAGE =
  "Usage: bun run shots [--list] [--width N] [--height N] [--dark] [--globals NAME:VALUE] [--hover SELECTOR] [--hover-at X,Y] [--wait MS] [--out DIR] [--url ORIGIN] [--rebuild] <story-id>…";

/** The largest viewport side, in pixels. A larger one fails inside Chromium
 *  with a stack trace, which is the failure these checks exist to stop. */
const MAX_PIXELS = 10_000;

/** The longest settle time, in milliseconds. A minute is far more than a
 *  chart needs, and a larger value looks like a hang. */
const MAX_WAIT_MS = 60_000;

/** A mistake on the command line. `main` prints its message and the usage
 *  line, with no stack trace, and exits 1. */
export class UsageError extends Error {}

/** A whole number from `min` to `max`. A bare `Number(...)` turned `abc` into
 *  `NaN`, which failed much later inside Playwright, and an empty value into 0. */
function wholeNumber(
  flag: string,
  raw: string,
  [min, max]: [number, number],
  unit: string,
) {
  const value = Number(raw);
  if (
    raw.trim() === "" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new UsageError(
      `${flag} takes a whole number of ${unit} from ${min} to ${max}. Got "${raw}".`,
    );
  }
  return value;
}

/** `X,Y`: two fractions of the hovered element's box, each from 0 to 1. The
 *  old parse was silent: a missing half fell back to 0.5, an empty one became
 *  0, and a word became `NaN`. */
function fractionPair(flag: string, raw: string): { x: number; y: number } {
  const fraction = (value: number | undefined): value is number =>
    value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1;
  const [x, y, extra] = raw
    .split(",")
    .map((part) => (part.trim() === "" ? Number.NaN : Number(part)));
  if (!fraction(x) || !fraction(y) || extra !== undefined) {
    throw new UsageError(
      `${flag} takes two fractions from 0 to 1 as X,Y, for example 0.5,0.5. Got "${raw}".`,
    );
  }
  return { x, y };
}

/** The options `argv` asks for. Throws `UsageError` for a bad command line. */
export function parseArgs(argv: string[]): Options {
  const options: Options = {
    storyIds: [],
    width: 900,
    height: 800,
    outDir: path.join(repoRoot, "story-shots"),
    globals: [],
    hoverAt: { x: 0.5, y: 0.5 },
    waitMs: 1200,
    list: false,
    rebuild: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError(`${arg} needs a value.`);
      i += 1;
      return value;
    };
    switch (arg) {
      case "--list":
        options.list = true;
        break;
      case "--width":
        options.width = wholeNumber(arg, next(), [1, MAX_PIXELS], "pixels");
        break;
      case "--height":
        options.height = wholeNumber(arg, next(), [1, MAX_PIXELS], "pixels");
        break;
      case "--out":
        options.outDir = path.resolve(repoRoot, next());
        break;
      case "--url":
        options.url = next().replace(/\/$/, "");
        break;
      case "--dark":
        options.globals.push("backgrounds.value:dark");
        break;
      case "--globals":
        options.globals.push(next());
        break;
      case "--hover":
        options.hover = next();
        break;
      case "--hover-at":
        options.hoverAt = fractionPair(arg, next());
        break;
      case "--wait":
        options.waitMs = wholeNumber(
          arg,
          next(),
          [0, MAX_WAIT_MS],
          "milliseconds",
        );
        break;
      case "--rebuild":
        options.rebuild = true;
        break;
      default:
        if (arg.startsWith("--")) throw new UsageError(`Unknown flag: ${arg}.`);
        options.storyIds.push(arg);
    }
  }

  return options;
}
