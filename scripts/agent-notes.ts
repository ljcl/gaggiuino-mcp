/**
 * Size budgets and load checks for the agent notes, printed by
 * `scripts/bundle-size.ts` beside the bundle budget.
 *
 * The root `AGENTS.md` loads into every session, so it has a budget in the
 * style of the bundle's: roughly 10% over the measured size, raised only on
 * purpose. The other notes load on demand: each nested `AGENTS.md` through the
 * `CLAUDE.md` link beside it, and each file in `.claude/rules/` when a file
 * that matches its `paths` list is read. Claude Code gives only the first
 * 40,000 characters of a file it loads on demand on a 200K context window
 * (code.claude.com/docs/en/memory, "Claude ignores the end of my subdirectory
 * CLAUDE.md"). The rest reaches the model only if it reads the file itself. So
 * that limit is a hard ceiling, not a budget with headroom.
 *
 * Two faults stop a file from loading and nothing else reports them: a nested
 * `AGENTS.md` with no `CLAUDE.md` link to it, and a `paths` pattern that
 * matches no file. Both fail here.
 *
 * Sizes are characters (code points), the unit of the documented limit.
 */
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

/** Measured 2026-12-03 at 57,044 characters, after the split of #248. */
const ROOT_MAX_CHARS = 63_000;

const ON_DEMAND_MAX_CHARS = 40_000;

export interface NoteRow {
  path: string;
  chars: number;
  max: number;
}

export interface NotesReport {
  rows: NoteRow[];
  errors: string[];
}

function chars(path: string): number {
  return [...readFileSync(path, "utf-8")].length;
}

/** The `paths` list of a rule's frontmatter, or undefined when it has none. */
function rulePaths(text: string): string[] | undefined {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) return undefined;
  const lines = match[1].split("\n");
  const start = lines.indexOf("paths:");
  if (start === -1) return undefined;
  const patterns: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^\s+-\s+"(.+)"$/.exec(line);
    if (!item) break;
    patterns.push(item[1]);
  }
  return patterns;
}

/** True when `link` is a symlink that resolves to `target`. */
function linksTo(link: string, target: string): boolean {
  try {
    if (!lstatSync(link).isSymbolicLink()) return false;
    return normalize(join(dirname(link), readlinkSync(link))) === target;
  } catch {
    return false;
  }
}

export function checkAgentNotes(): NotesReport {
  // Untracked files count too, so a new note is checked before its commit.
  const tracked = Bun.spawnSync([
    "git",
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ])
    .stdout.toString()
    .split("\0")
    .filter(Boolean);
  const nested = tracked.filter((path) => path.endsWith("/AGENTS.md"));
  const rules = tracked.filter(
    (path) => path.startsWith(".claude/rules/") && path.endsWith(".md"),
  );

  const rows: NoteRow[] = [
    { path: "AGENTS.md", chars: chars("AGENTS.md"), max: ROOT_MAX_CHARS },
  ];
  const errors: string[] = [];

  for (const path of [...nested, ...rules]) {
    rows.push({ path, chars: chars(path), max: ON_DEMAND_MAX_CHARS });
  }

  for (const path of ["AGENTS.md", ...nested]) {
    const link = join(dirname(path), "CLAUDE.md");
    if (!linksTo(link, path)) {
      errors.push(
        `${link} is not a symlink to ${path}, so Claude Code never loads ${path}. Run \`ln -s AGENTS.md CLAUDE.md\` in ${dirname(path)}.`,
      );
    }
  }

  for (const path of rules) {
    const patterns = rulePaths(readFileSync(path, "utf-8"));
    if (!patterns || patterns.length === 0) {
      errors.push(
        `${path} has no \`paths\` list, so it loads into every session. Give it one, or move its text into the root AGENTS.md.`,
      );
      continue;
    }
    for (const pattern of patterns) {
      const glob = new Bun.Glob(pattern);
      if (!tracked.some((file) => glob.match(file))) {
        errors.push(
          `${path}: the pattern "${pattern}" matches no tracked file, so it never loads the rule.`,
        );
      }
    }
  }

  for (const row of rows) {
    if (row.chars > row.max) {
      errors.push(
        row.max === ON_DEMAND_MAX_CHARS
          ? `${row.path} is ${row.chars} characters. Claude Code gives only the first ${ON_DEMAND_MAX_CHARS} of a file it loads on demand. Split it.`
          : `${row.path} is ${row.chars} characters, over its ${row.max} budget. Move package records into the package's AGENTS.md, or raise the budget in scripts/agent-notes.ts with a note saying why.`,
      );
    }
  }

  return { rows, errors };
}
