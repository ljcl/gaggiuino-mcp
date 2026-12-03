import path from "node:path";
import { describe, expect, it } from "vitest";
import { runScript, STACK_FRAME } from "./run-script";
import { parseArgs, repoRoot, UsageError } from "./story-shots-args";

/**
 * `bun run shots` with a bad command line. A bare `Number(...)` used to turn
 * `--width abc` into `NaN`, which failed deep inside Playwright, and a bad
 * `--hover-at` fell back to defaults without a word. Now the script prints one
 * line that names the flag and the value, then the usage line, and exits 1.
 *
 * Each refused run also passes `--list --url` with a closed port. A script
 * that wrongly accepts the flags then fails fast on a refused fetch. It does
 * not build Storybook, start a browser or write a screenshot.
 */
const USAGE = /^Usage: bun run shots /;
const NOTHING_LISTENS = ["--list", "--url", "http://127.0.0.1:1"];

describe.concurrent("scripts/story-shots.ts flags", () => {
  it.each([
    [
      ["--width", "abc"],
      '--width takes a whole number of pixels from 1 to 10000. Got "abc".',
    ],
    [["--width", "0"], 'Got "0".'],
    // Past Chromium's limit, which failed inside Playwright with a stack.
    [["--width", "10001"], 'Got "10001".'],
    [
      ["--height", "12.5"],
      '--height takes a whole number of pixels from 1 to 10000. Got "12.5".',
    ],
    [["--height", "10001"], 'Got "10001".'],
    // Number("") is 0, which --wait would otherwise accept.
    [["--wait", ""], 'Got "".'],
    [
      ["--wait", "-1"],
      '--wait takes a whole number of milliseconds from 0 to 60000. Got "-1".',
    ],
    // A wait that long looks like a hang.
    [["--wait", "60001"], 'Got "60001".'],
    [
      ["--hover-at", "abc"],
      '--hover-at takes two fractions from 0 to 1 as X,Y, for example 0.5,0.5. Got "abc".',
    ],
    [["--hover-at", "0.5"], 'Got "0.5".'],
    [["--hover-at", "0.5,abc"], 'Got "0.5,abc".'],
    [["--hover-at", ",0.5"], 'Got ",0.5".'],
    [["--hover-at", "1.5,0.5"], 'Got "1.5,0.5".'],
    [["--hover-at", "0.5,0.5,0.5"], 'Got "0.5,0.5,0.5".'],
    [["--bogus"], "Unknown flag: --bogus."],
    // Last, so the flag has no value to take.
    [["--width"], "--width needs a value."],
  ])("refuses %j", async (flags, message) => {
    const run = await runScript("story-shots.ts", [
      ...NOTHING_LISTENS,
      ...flags,
    ]);
    // The message, then the usage line, and nothing else: no stack trace, and
    // no sign of the script carrying on to a build or a browser.
    const [first, usage, ...rest] = run.stderr.trimEnd().split("\n");
    expect(first).toContain(message);
    expect(usage).toMatch(USAGE);
    expect(rest).toEqual([]);
    expect(run.stderr).not.toMatch(STACK_FRAME);
    expect(run.stdout).toBe("");
    expect(run.status).toBe(1);
  });

  it("accepts the edge of each range", async () => {
    // With no story id and no --list, the script prints the usage line and
    // stops. So valid flags can be checked with no build: only that line
    // comes back. The values they parse to are checked below.
    const run = await runScript("story-shots.ts", [
      "--width",
      "1",
      "--height",
      "10000",
      "--wait",
      "0",
      "--hover-at",
      "0,1",
    ]);
    expect(run.stderr.trimEnd().split("\n")).toEqual([
      expect.stringMatching(USAGE),
    ]);
    expect(run.status).toBe(1);
  });
});

/**
 * The values a parse returns. The process tests above see only whether a
 * run was refused, so a parse that swapped X and Y, or kept a default, would
 * pass every one of them.
 */
describe("parseArgs", () => {
  it("keeps each value it accepts, at both edges of each range", () => {
    expect(
      parseArgs([
        "--width",
        "1",
        "--height",
        "10000",
        "--wait",
        "60000",
        "--hover-at",
        "0,1",
        "a--story",
      ]),
    ).toMatchObject({
      height: 10_000,
      hoverAt: { x: 0, y: 1 },
      storyIds: ["a--story"],
      waitMs: 60_000,
      width: 1,
    });
    expect(
      parseArgs([
        "--width",
        "10000",
        "--height",
        "1",
        "--wait",
        "0",
        "--hover-at",
        "1,0.25",
      ]),
    ).toMatchObject({
      height: 1,
      hoverAt: { x: 1, y: 0.25 },
      waitMs: 0,
      width: 10_000,
    });
  });

  it("gives the defaults when no flag is passed", () => {
    expect(parseArgs([])).toEqual({
      globals: [],
      height: 800,
      hoverAt: { x: 0.5, y: 0.5 },
      list: false,
      outDir: path.join(repoRoot, "story-shots"),
      rebuild: false,
      storyIds: [],
      waitMs: 1200,
      width: 900,
    });
  });

  it("reads the other flags", () => {
    expect(
      parseArgs([
        "--list",
        "--dark",
        "--globals",
        "hostTheme:claude",
        "--hover",
        "svg",
        "--url",
        "http://localhost:6006/",
        "--out",
        "shots",
        "--rebuild",
      ]),
    ).toMatchObject({
      globals: ["backgrounds.value:dark", "hostTheme:claude"],
      hover: "svg",
      list: true,
      outDir: path.join(repoRoot, "shots"),
      rebuild: true,
      url: "http://localhost:6006",
    });
  });

  it("throws a UsageError for a bad value", () => {
    expect(() => parseArgs(["--width", "10001"])).toThrow(UsageError);
  });
});
