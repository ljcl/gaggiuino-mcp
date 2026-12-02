import { describe, expect, it } from "vitest";
import { runScript, STACK_FRAME } from "./run-script";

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
      '--width takes a whole number of pixels, 1 or more. Got "abc".',
    ],
    [["--width", "0"], 'Got "0".'],
    [
      ["--height", "12.5"],
      '--height takes a whole number of pixels, 1 or more. Got "12.5".',
    ],
    // Number("") is 0, which --wait would otherwise accept.
    [["--wait", ""], 'Got "".'],
    [
      ["--wait", "-1"],
      '--wait takes a whole number of milliseconds, 0 or more. Got "-1".',
    ],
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
    // comes back.
    const run = await runScript("story-shots.ts", [
      "--width",
      "1",
      "--height",
      "1",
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
