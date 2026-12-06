import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { runScript } from "./run-script";

/**
 * `scripts/agent-notes.ts`, run as `bun run size` runs it. Each fault case
 * builds a small git repo that is clean but for one fault, so a check that
 * reports too much fails the clean case, and a check that reports too little
 * fails its own case.
 *
 * The last test runs on this repo, and pins the records that the split of
 * #248 first left out of reach of the files they bind.
 */
const REPO = fileURLToPath(new URL("..", import.meta.url));

const ROOT_AGENTS = `# Fixture

## Where the other records are

| Before you change | Read |
| --- | --- |
| a file in \`pkg/\` | [\`pkg/AGENTS.md\`](pkg/AGENTS.md) |
| a file in \`tools/\` | [\`.claude/rules/run.md\`](.claude/rules/run.md) |

## Next
`;

function rule(frontmatter: string, body = "Keep `run.ts` small.\n"): string {
  return `---\n${frontmatter}\n---\n\n# Run\n\n${body}`;
}

const BASE: Record<string, string> = {
  ".claude/rules/run.md": rule('paths:\n  - "tools/run.ts"'),
  "AGENTS.md": ROOT_AGENTS,
  "pkg/AGENTS.md": "# pkg\n",
  "pkg/src/a.ts": "",
  "tools/other.ts": "",
  "tools/run.ts": "",
};

const repos: string[] = [];
afterAll(() => {
  for (const repo of repos) rmSync(repo, { force: true, recursive: true });
});

/** A git repo with the base files, `changes` applied, and the links. */
function makeRepo(
  changes: Record<string, string | null> = {},
  links = ["CLAUDE.md", "pkg/CLAUDE.md"],
): string {
  const repo = mkdtempSync(join(tmpdir(), "agent-notes-"));
  repos.push(repo);
  spawnSync("git", ["init", "-q", repo]);
  for (const [path, text] of Object.entries({ ...BASE, ...changes })) {
    if (text === null) continue;
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  for (const link of links) symlinkSync("AGENTS.md", join(repo, link));
  return repo;
}

function check(repo: string) {
  return runScript("./agent-notes.ts", ["--root", repo]);
}

describe.concurrent("scripts/agent-notes.ts", () => {
  it("passes a repo with no fault", async () => {
    const run = await check(makeRepo());
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it.each([
    ["a comma-separated string", 'paths: "tools/run.ts, tools/other.ts"'],
    ["one string", "paths: tools/run.ts"],
    ["a list of plain items", "paths:\n  - tools/run.ts\n  - tools/other.ts"],
    ["a list of single-quoted items", "paths:\n  - 'tools/run.ts'"],
  ])("reads `paths` written as %s", async (_, frontmatter) => {
    const run = await check(
      makeRepo({ ".claude/rules/run.md": rule(frontmatter) }),
    );
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it.each([
    [
      "frontmatter that does not parse",
      rule('paths: ["tools/run.ts"'),
      "frontmatter does not parse",
    ],
    [
      "no `paths`",
      rule("description: none"),
      "has no `paths` list, so it loads into every session",
    ],
    [
      "a string with a comma inside braces",
      rule('paths: "tools/{run,other}.ts"'),
      "Write `paths` as a list",
    ],
    [
      "a brace alternative that matches nothing",
      rule('paths:\n  - "tools/{run,gone}.ts"'),
      '"tools/gone.ts", from the pattern "tools/{run,gone}.ts", matches no file',
    ],
    [
      "a mention its `paths` do not load for",
      rule('paths:\n  - "tools/run.ts"', "Keep `run.ts` beside `a.ts`.\n"),
      "names `a.ts`, but its `paths` do not load it for pkg/src/a.ts",
    ],
    [
      "an excuse for a file its `paths` load",
      rule(
        'paths:\n  - "tools/run.ts"\nnot-loaded-for:\n  run.ts: "It binds nothing."',
      ),
      "lists `run.ts` under `not-loaded-for`, but its `paths` load it",
    ],
    [
      "an excuse for a file it does not name",
      rule(
        'paths:\n  - "tools/run.ts"\nnot-loaded-for:\n  a.ts: "It binds nothing."',
      ),
      "lists `a.ts` under `not-loaded-for`, but its text does not name it",
    ],
    [
      "an excuse with no reason",
      rule('paths:\n  - "tools/run.ts"\nnot-loaded-for:\n  a.ts: ""'),
      "`not-loaded-for` must map each file name to the reason",
    ],
  ])("fails a rule with %s", async (_, text, message) => {
    const run = await check(makeRepo({ ".claude/rules/run.md": text }));
    expect(run.stderr).toContain(message);
    expect(run.status).toBe(1);
  });

  it("accepts a mention that `not-loaded-for` excuses", async () => {
    const text = rule(
      'paths:\n  - "tools/run.ts"\nnot-loaded-for:\n  a.ts: "Named as a neighbour."',
      "Keep `run.ts` beside `a.ts`.\n",
    );
    const run = await check(makeRepo({ ".claude/rules/run.md": text }));
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("fails a nested AGENTS.md with no CLAUDE.md link", async () => {
    const run = await check(makeRepo({}, ["CLAUDE.md"]));
    expect(run.stderr).toContain(
      "pkg/CLAUDE.md is not a symlink to pkg/AGENTS.md",
    );
    expect(run.status).toBe(1);
  });

  it("fails a file a rule loads for that no index row leads to", async () => {
    const run = await check(
      makeRepo({
        ".claude/rules/run.md": rule(
          'paths:\n  - "tools/run.ts"\n  - "extra/x.ts"',
        ),
        "extra/x.ts": "",
      }),
    );
    expect(run.stderr).toContain(
      ".claude/rules/run.md loads for extra/x.ts, but no row of the index",
    );
    expect(run.status).toBe(1);
  });

  it("follows a row through the one file it links", async () => {
    const changes = {
      ".claude/rules/run.md": rule(
        'paths:\n  - "tools/run.ts"\n  - "pkg/src/a.ts"',
      ),
    };
    const unlinked = await check(makeRepo(changes));
    expect(unlinked.stderr).toContain("loads for pkg/src/a.ts");

    const linked = await check(
      makeRepo({
        ...changes,
        "pkg/AGENTS.md": "# pkg\n\nSee [run](../.claude/rules/run.md).\n",
      }),
    );
    expect(linked.stderr).toBe("");
    expect(linked.status).toBe(0);
  });

  it("fails a cached turbo task that counts the notes", async () => {
    const turbo = {
      tasks: {
        "//#lint": {},
        build: { inputs: ["$TURBO_DEFAULT$", "!AGENTS.md", "!CLAUDE.md"] },
        dev: { cache: false },
        test: {},
      },
    };
    const run = await check(makeRepo({ "turbo.json": JSON.stringify(turbo) }));
    expect(run.stderr).toContain('turbo.json: the task "test" counts');
    expect(run.stderr).not.toContain('"build"');
    expect(run.stderr).not.toContain('"dev"');
    expect(run.stderr).not.toContain("//#lint");
    expect(run.status).toBe(1);
  });

  it.each([
    ["no excludes", ['"pkg/**"'], 1],
    [
      "excludes before a pattern",
      ['"!**/AGENTS.md"', '"!**/CLAUDE.md"', '"pkg/**"'],
      1,
    ],
    ["excludes last", ['"pkg/**"', '"!**/AGENTS.md"', '"!**/CLAUDE.md"'], 0],
    ["no pattern that sees the notes", ['"tools/**"'], 0],
  ])("checks push paths with %s", async (_, patterns, status) => {
    const workflow = `on:\n  push:\n    paths:\n${patterns.map((p) => `      - ${p}`).join("\n")}\njobs: {}\n`;
    const run = await check(
      makeRepo({ ".github/workflows/site.yml": workflow }),
    );
    expect(run.status).toBe(status);
    if (status === 1) {
      expect(run.stderr).toContain(
        ".github/workflows/site.yml: the `push` paths count the notes files",
      );
    }
  });

  it.each([
    ["without the quantifier", "", 1],
    [
      "with some-with-excludes",
      "          predicate-quantifier: some-with-excludes\n",
      0,
    ],
  ])("checks a paths-filter step %s", async (_, quantifier, status) => {
    const workflow = `on: pull_request
jobs:
  changes:
    runs-on: ubuntu-latest
    steps:
      - uses: dorny/paths-filter@0000000000000000000000000000000000000000
        with:
${quantifier}          filters: |
            code:
              - "pkg/**"
              - "!**/AGENTS.md"
              - "!**/CLAUDE.md"
`;
    const run = await check(
      makeRepo({ ".github/workflows/changes.yml": workflow }),
    );
    expect(run.status).toBe(status);
    if (status === 1) {
      expect(run.stderr).toContain(
        "the `code` filter of the `changes` job counts the notes files",
      );
    }
  });

  it("lists the notes that load for a file", async () => {
    const repo = makeRepo();
    const nested = await runScript("./agent-notes.ts", [
      "--root",
      repo,
      "--for",
      "pkg/src/a.ts",
    ]);
    expect(nested.stdout.trim().split("\n")).toEqual([
      "AGENTS.md",
      "pkg/AGENTS.md",
    ]);
    const ruled = await runScript("./agent-notes.ts", [
      "--root",
      repo,
      "--for",
      "tools/run.ts",
    ]);
    expect(ruled.stdout.trim().split("\n")).toEqual([
      "AGENTS.md",
      ".claude/rules/run.md",
    ]);
  });

  // Each rule here binds the file: oauth.md keeps the scope gate in
  // `handleMcp` (http.ts), outside `handleToolCall` (server.ts), and keeps
  // `writeToolDisabled` (tools.ts) an isError. http.md asks each handler in
  // tools.ts that catches an unreachable machine to log why. guidance.md
  // covers the skills handlers in server.ts, the override guard in index.ts
  // and the unit trap in profileShape.ts. profiles.md keeps errors.ts free of
  // per-endpoint branches.
  it.each([
    ["apps/server/src/http.ts", ".claude/rules/server/oauth.md"],
    ["apps/server/src/server.ts", ".claude/rules/server/oauth.md"],
    ["apps/server/src/tools.ts", ".claude/rules/server/oauth.md"],
    ["apps/server/src/tools.ts", ".claude/rules/server/http.md"],
    ["apps/server/src/server.ts", ".claude/rules/server/guidance.md"],
    ["apps/server/src/index.ts", ".claude/rules/server/guidance.md"],
    ["apps/server/src/profileShape.ts", ".claude/rules/server/guidance.md"],
    ["apps/server/src/errors.ts", ".claude/rules/server/profiles.md"],
  ])("in this repo, %s loads %s", async (file, note) => {
    const run = await runScript("./agent-notes.ts", [
      "--root",
      REPO,
      "--for",
      file,
    ]);
    expect(run.status).toBe(0);
    expect(run.stdout.split("\n")).toContain(note);
  });
});
