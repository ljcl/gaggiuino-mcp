/**
 * Size budgets and load checks for the agent notes. `scripts/bundle-size.ts`
 * prints them beside the bundle budget, and `bun scripts/agent-notes.ts` runs
 * them alone.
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
 * A note that does not load is a silent fault: the agent works on without the
 * record and nothing says so. Each check below catches one way that happens.
 *
 * - A nested `AGENTS.md` with no `CLAUDE.md` link to it never loads.
 * - A rule whose frontmatter does not parse, or that has no `paths`, loads
 *   into every session.
 * - A `paths` pattern that matches no file loads the rule for nothing. A brace
 *   group is checked one alternative at a time, so a renamed file in
 *   `{a,b}*.ts` is found although `b` still matches.
 * - A rule that names a source file in backticks binds that file, so its
 *   `paths` must load it for that file. A mention that binds nothing in the
 *   file is listed under `not-loaded-for` in the frontmatter, with the reason.
 *   Claude Code reads only `paths` and strips the frontmatter, so the reason
 *   costs no context.
 * - Other agents load nothing on their own and follow the index at the top of
 *   the root `AGENTS.md`. Each file a note loads for must have a row there
 *   that leads to the note: directly, or through the one file the row links.
 * - A notes file is not a build input. Turbo and the workflow path filters
 *   must leave the nested `AGENTS.md` and `CLAUDE.md` out, or a notes edit
 *   re-runs every build, test and image after it.
 *
 * Sizes are characters (code points), the unit of the documented limit.
 */
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

/**
 * Measured 2026-12-03 at 59,255 characters, after the split of #248 and its
 * review, which added index rows and the list of these checks.
 */
const ROOT_MAX_CHARS = 65_000;

const ON_DEMAND_MAX_CHARS = 40_000;

/** The heading of the index in the root `AGENTS.md`. */
const INDEX_HEADING = "## Where the other records are";

/** A backticked source file name in a rule's text. */
const MENTION = /`([\w./@-]+\.(?:ts|tsx|sh))`/g;

/** What a workflow path filter must leave out. */
const NOTES_EXCLUDES = ["!**/AGENTS.md", "!**/CLAUDE.md"];

/** What a turbo package task must leave out of its inputs. */
const TURBO_EXCLUDES = ["!AGENTS.md", "!CLAUDE.md"];

export interface NoteRow {
  path: string;
  chars: number;
  max: number;
}

export interface NotesReport {
  rows: NoteRow[];
  errors: string[];
}

interface RuleFrontmatter {
  /** The `paths` patterns as written, or undefined when there are none. */
  paths?: string[];
  /** File name to the reason the rule names it but does not load for it. */
  notLoadedFor: Map<string, string>;
  /** Why the frontmatter cannot be used, when it cannot. */
  error?: string;
}

/** Splits `text` at each `separator` that is not inside braces. */
function splitOutsideBraces(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") depth--;
    else if (text[i] === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * Every pattern a brace group stands for: `a/{b,c}.ts` is `a/b.ts` and
 * `a/c.ts`. Nested groups expand too. A pattern with no group, or with
 * braces that do not balance, comes back as it is.
 */
function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  if (open === -1) return [pattern];
  let depth = 0;
  for (let i = open; i < pattern.length; i++) {
    if (pattern[i] === "{") depth++;
    else if (pattern[i] === "}" && --depth === 0) {
      const head = pattern.slice(0, open);
      const tail = pattern.slice(i + 1);
      return splitOutsideBraces(pattern.slice(open + 1, i), ",").flatMap(
        (alternative) => expandBraces(head + alternative + tail),
      );
    }
  }
  return [pattern];
}

/**
 * Reads a rule's frontmatter the way Claude Code does: YAML between `---`
 * lines, with `paths` as a list or as a comma-separated string.
 */
function parseRuleFrontmatter(text: string): RuleFrontmatter {
  const notLoadedFor = new Map<string, string>();
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) return { notLoadedFor };
  let data: unknown;
  try {
    data = Bun.YAML.parse(match[1]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      notLoadedFor,
      error: `its frontmatter does not parse (${reason}), so Claude Code ignores it and loads the rule into every session`,
    };
  }
  if (typeof data !== "object" || data === null) return { notLoadedFor };
  const fields = data as Record<string, unknown>;

  const excused = fields["not-loaded-for"];
  if (excused !== undefined) {
    const entries =
      typeof excused === "object" && excused !== null && !Array.isArray(excused)
        ? Object.entries(excused)
        : [];
    if (
      entries.length === 0 ||
      entries.some(([, reason]) => typeof reason !== "string" || !reason)
    ) {
      return {
        notLoadedFor,
        error:
          "`not-loaded-for` must map each file name to the reason, as `name.ts: reason`",
      };
    }
    for (const [name, reason] of entries) notLoadedFor.set(name, reason);
  }

  const paths = fields.paths;
  if (typeof paths === "string") {
    // Claude Code does not say how it splits a string with a comma inside
    // braces, so only the list form is certain for one.
    if (/\{[^}]*,/.test(paths)) {
      return {
        notLoadedFor,
        error:
          "its `paths` string has a comma inside braces, and Claude Code may split it there. Write `paths` as a list",
      };
    }
    return {
      notLoadedFor,
      paths: splitOutsideBraces(paths, ",")
        .map((pattern) => pattern.trim())
        .filter(Boolean),
    };
  }
  if (Array.isArray(paths)) {
    return {
      notLoadedFor,
      paths: paths.filter((pattern) => typeof pattern === "string"),
    };
  }
  return { notLoadedFor };
}

/** True when `link` is a symlink that resolves to `target`. */
function linksTo(root: string, link: string, target: string): boolean {
  try {
    const path = join(root, link);
    if (!lstatSync(path).isSymbolicLink()) return false;
    return normalize(join(dirname(link), readlinkSync(path))) === target;
  } catch {
    return false;
  }
}

/** The repo paths of the markdown links in `text`, read from `from`. */
function linkTargets(text: string, from: string): string[] {
  return [...text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
    .map((match) => match[1])
    .filter((target) => !/^[a-z]+:/.test(target))
    .map((target) => normalize(join(dirname(from), target)));
}

interface IndexRow {
  /** The backticked folders (ending in `/`), files and globs it covers. */
  covers: string[];
  /** The notes it links to. */
  links: string[];
}

/** The rows of the index table in the root `AGENTS.md`. */
function readIndex(rootText: string): IndexRow[] | undefined {
  const start = rootText.indexOf(`\n${INDEX_HEADING}\n`);
  if (start === -1) return undefined;
  const rest = rootText.slice(start + INDEX_HEADING.length + 2);
  const end = rest.search(/^## /m);
  const section = end === -1 ? rest : rest.slice(0, end);
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) => {
      const [covers = "", links = ""] = line.split("|").slice(1);
      return {
        covers: [...covers.matchAll(/`([^`]+)`/g)].map((match) => match[1]),
        links: linkTargets(links, "AGENTS.md"),
      };
    });
}

function covers(item: string, file: string): boolean {
  return item.endsWith("/")
    ? file.startsWith(item)
    : new Bun.Glob(item).match(file);
}

/** Every file in the repo, untracked ones too, so new notes are checked. */
function listFiles(root: string): string[] {
  return Bun.spawnSync([
    "git",
    "-C",
    root,
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ])
    .stdout.toString()
    .split("\0")
    .filter(Boolean);
}

/** The repo's notes and what each one loads for. */
interface Notes {
  files: string[];
  nested: string[];
  rules: Map<string, RuleFrontmatter>;
  read: (path: string) => string;
}

function readNotes(root: string): Notes {
  const files = listFiles(root);
  const read = (path: string) => readFileSync(join(root, path), "utf-8");
  const nested = files.filter((path) => path.endsWith("/AGENTS.md"));
  const rules = new Map<string, RuleFrontmatter>();
  for (const path of files) {
    if (path.startsWith(".claude/rules/") && path.endsWith(".md")) {
      rules.set(path, parseRuleFrontmatter(read(path)));
    }
  }
  return { files, nested, read, rules };
}

/** True when a rule with these `paths` loads for `file`. */
function ruleLoadsFor(paths: string[], file: string): boolean {
  return paths
    .flatMap(expandBraces)
    .some((pattern) => new Bun.Glob(pattern).match(file));
}

/** The notes Claude Code loads when a session reads `file`. */
function notesFor(file: string, root = "."): string[] {
  const notes = readNotes(root);
  const loaded = ["AGENTS.md"];
  for (const path of notes.nested) {
    if (file.startsWith(`${dirname(path)}/`)) loaded.push(path);
  }
  for (const [path, rule] of notes.rules) {
    if (!rule.paths || ruleLoadsFor(rule.paths, file)) loaded.push(path);
  }
  return loaded;
}

/** A rule's backticked source files that its own `paths` do not load for. */
function checkMentions(
  path: string,
  rule: RuleFrontmatter,
  notes: Notes,
): string[] {
  const errors: string[] = [];
  const paths = rule.paths ?? [];
  const mentioned = new Set(
    [...notes.read(path).matchAll(MENTION)].map((match) => match[1]),
  );
  for (const name of mentioned) {
    const files = notes.files.filter(
      (file) => file === name || file.endsWith(`/${name}`),
    );
    if (files.length === 0) continue;
    const loaded = files.some((file) => ruleLoadsFor(paths, file));
    if (!loaded && !rule.notLoadedFor.has(name)) {
      errors.push(
        `${path} names \`${name}\`, but its \`paths\` do not load it for ${files.join(", ")}. Add the file to \`paths\`. If the mention binds nothing in that file, list it under \`not-loaded-for\` with the reason.`,
      );
    }
    if (loaded && rule.notLoadedFor.has(name)) {
      errors.push(
        `${path} lists \`${name}\` under \`not-loaded-for\`, but its \`paths\` load it. Remove the entry.`,
      );
    }
  }
  for (const name of rule.notLoadedFor.keys()) {
    if (!mentioned.has(name)) {
      errors.push(
        `${path} lists \`${name}\` under \`not-loaded-for\`, but its text does not name it. Remove the entry.`,
      );
    }
  }
  return errors;
}

/** Files a note loads for that no row of the root index leads to it for. */
function checkIndex(notes: Notes): string[] {
  const index = readIndex(notes.read("AGENTS.md"));
  if (!index) {
    return [
      `AGENTS.md has no "${INDEX_HEADING.slice(3)}" section, so other agents cannot find the nested notes.`,
    ];
  }
  const linksOf = new Map<string, string[]>();
  for (const path of [...notes.nested, ...notes.rules.keys()]) {
    linksOf.set(path, linkTargets(notes.read(path), path));
  }
  const leadsTo = (row: IndexRow, note: string) =>
    row.links.some(
      (link) => link === note || (linksOf.get(link) ?? []).includes(note),
    );

  const errors: string[] = [];
  const loads = new Map<string, string[]>();
  for (const path of notes.nested) {
    const folder = `${dirname(path)}/`;
    loads.set(
      path,
      notes.files.filter((file) => file.startsWith(folder)),
    );
  }
  for (const [path, rule] of notes.rules) {
    const paths = rule.paths ?? [];
    loads.set(
      path,
      notes.files.filter((file) => ruleLoadsFor(paths, file)),
    );
  }
  for (const [note, files] of loads) {
    const missed = files.filter(
      (file) =>
        !index.some(
          (row) =>
            leadsTo(row, note) && row.covers.some((item) => covers(item, file)),
        ),
    );
    if (missed.length > 0) {
      const shown = missed.slice(0, 3).join(", ");
      const more = missed.length > 3 ? ` and ${missed.length - 3} more` : "";
      errors.push(
        `${note} loads for ${shown}${more}, but no row of the index in AGENTS.md leads to it for them. Add a row, or link ${note} from the file that the row names.`,
      );
    }
  }
  return errors;
}

/** Turbo tasks and workflow path filters that count a notes edit. */
function checkBuildInputs(root: string, notes: Notes): string[] {
  const errors: string[] = [];
  const notesFiles = notes.files.filter((file) =>
    /.\/(AGENTS|CLAUDE)\.md$/.test(file),
  );

  if (existsSync(join(root, "turbo.json"))) {
    const turbo = JSON.parse(notes.read("turbo.json")) as {
      tasks?: Record<string, { cache?: boolean; inputs?: string[] }>;
    };
    for (const [name, task] of Object.entries(turbo.tasks ?? {})) {
      if (name.startsWith("//#") || task.cache === false) continue;
      if (!TURBO_EXCLUDES.every((item) => task.inputs?.includes(item))) {
        errors.push(
          `turbo.json: the task "${name}" counts the notes files as inputs, so a notes edit re-runs it and every task after it. Add "$TURBO_DEFAULT$", ${TURBO_EXCLUDES.map((item) => `"${item}"`).join(" and ")} to its inputs.`,
        );
      }
    }
  }

  // A filter needs the excludes only when it would see a notes file at all.
  const watchesNotes = (patterns: string[]) =>
    patterns.some(
      (pattern) =>
        !pattern.startsWith("!") &&
        notesFiles.some((file) => new Bun.Glob(pattern).match(file)),
    );
  const excludesAfterLast = (patterns: string[]) => {
    const lastPositive = patterns.findLastIndex((p) => !p.startsWith("!"));
    return NOTES_EXCLUDES.every(
      (item) => patterns.indexOf(item) > lastPositive,
    );
  };

  for (const file of notes.files) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file)) continue;
    const workflow = Bun.YAML.parse(notes.read(file)) as {
      on?: Record<string, { paths?: string[] } | null> | string | string[];
      jobs?: Record<
        string,
        { steps?: { uses?: string; with?: Record<string, string> }[] }
      >;
    };
    if (workflow.on && typeof workflow.on === "object") {
      for (const [event, trigger] of Object.entries(workflow.on)) {
        const paths = trigger?.paths;
        if (!Array.isArray(paths) || !watchesNotes(paths)) continue;
        if (!excludesAfterLast(paths)) {
          errors.push(
            `${file}: the \`${event}\` paths count the notes files, so a notes edit starts this workflow. End the list with ${NOTES_EXCLUDES.map((item) => `"${item}"`).join(" and ")}.`,
          );
        }
      }
    }
    for (const [job, { steps = [] }] of Object.entries(workflow.jobs ?? {})) {
      for (const step of steps) {
        if (!step.uses?.startsWith("dorny/paths-filter@")) continue;
        const filters = Bun.YAML.parse(step.with?.filters ?? "") as Record<
          string,
          string[]
        > | null;
        for (const [name, patterns] of Object.entries(filters ?? {})) {
          if (!Array.isArray(patterns) || !watchesNotes(patterns)) continue;
          // Under the default quantifier, "some", a negated pattern matches
          // every other file, so the excludes only work under this one.
          if (
            step.with?.["predicate-quantifier"] !== "some-with-excludes" ||
            !excludesAfterLast(patterns)
          ) {
            errors.push(
              `${file}: the \`${name}\` filter of the \`${job}\` job counts the notes files. Set \`predicate-quantifier: some-with-excludes\` and end the filter with ${NOTES_EXCLUDES.map((item) => `"${item}"`).join(" and ")}.`,
            );
          }
        }
      }
    }
  }
  return errors;
}

export function checkAgentNotes(root = "."): NotesReport {
  const notes = readNotes(root);
  const chars = (path: string) => [...notes.read(path)].length;

  const rows: NoteRow[] = [
    { path: "AGENTS.md", chars: chars("AGENTS.md"), max: ROOT_MAX_CHARS },
  ];
  const errors: string[] = [];

  for (const path of [...notes.nested, ...notes.rules.keys()]) {
    rows.push({ path, chars: chars(path), max: ON_DEMAND_MAX_CHARS });
  }

  for (const path of ["AGENTS.md", ...notes.nested]) {
    const link = join(dirname(path), "CLAUDE.md");
    if (!linksTo(root, link, path)) {
      errors.push(
        `${link} is not a symlink to ${path}, so Claude Code never loads ${path}. Run \`ln -s AGENTS.md CLAUDE.md\` in ${dirname(path)}.`,
      );
    }
  }

  for (const [path, rule] of notes.rules) {
    if (rule.error) {
      errors.push(`${path}: ${rule.error}.`);
      continue;
    }
    if (!rule.paths || rule.paths.length === 0) {
      errors.push(
        `${path} has no \`paths\` list, so it loads into every session. Give it one, or move its text into the root AGENTS.md.`,
      );
      continue;
    }
    for (const pattern of rule.paths) {
      for (const expanded of expandBraces(pattern)) {
        const glob = new Bun.Glob(expanded);
        if (!notes.files.some((file) => glob.match(file))) {
          errors.push(
            expanded === pattern
              ? `${path}: the pattern "${pattern}" matches no file, so it never loads the rule.`
              : `${path}: "${expanded}", from the pattern "${pattern}", matches no file. Remove that alternative, or fix its name.`,
          );
        }
      }
    }
    errors.push(...checkMentions(path, rule, notes));
  }

  errors.push(...checkIndex(notes), ...checkBuildInputs(root, notes));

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

const USAGE = "Usage: bun scripts/agent-notes.ts [--root DIR] [--for FILE]";

if (import.meta.main) {
  const args = process.argv.slice(2);
  let root = ".";
  let file: string | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]];
    if (value === undefined || !["--root", "--for"].includes(flag)) {
      console.error(USAGE);
      process.exit(2);
    }
    if (flag === "--root") root = value;
    else file = value;
  }
  if (file) {
    // The notes Claude Code loads for one file, in the order it finds them.
    for (const note of notesFor(file, root)) console.log(note);
  } else {
    const { errors } = checkAgentNotes(root);
    for (const error of errors) console.error(error);
    if (errors.length > 0) process.exit(1);
    console.log("The agent notes pass every check.");
  }
}
