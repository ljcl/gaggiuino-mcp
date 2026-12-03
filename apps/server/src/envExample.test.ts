import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  DEFAULT_HOST,
  DEFAULT_MACHINE_URL,
  DEFAULT_PORT,
  loadServerConfig,
} from "./config";
import { parseLogLevel } from "./logging";
import { loadSecurityConfig } from "./mcpAuth";

/**
 * `.env.example` is the file the deployment path tells users to copy, so a
 * variable missing from it is a variable most users never learn exists.
 *
 * These assertions exist so the next omission is a build failure instead.
 */
const TEMPLATE = fileURLToPath(
  new URL("../../../.env.example", import.meta.url),
);

/**
 * Every environment variable the server reads, discovered by scanning the
 * source rather than listed here — a hand-maintained list is exactly what can
 * drift.
 *
 * `env.NAME` catches both `process.env.NAME` and the injected
 * `Record<string, string | undefined>` that `loadServerConfig` and
 * `loadSecurityConfig` take, which is every shape this server uses.
 */
function variablesReadFromSource(): Map<string, string[]> {
  const root = fileURLToPath(new URL("./", import.meta.url));
  const readers = new Map<string, string[]>();
  // Recursive, because the scan is the guard: variables are read from
  // subdirectories (`src/oauth/`) that a flat scan of `src/*.ts` would miss.
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const label = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        walk(join(dir, entry.name), `${label}/`);
        continue;
      }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) {
        continue;
      }
      const source = readFileSync(join(dir, entry.name), "utf-8");
      for (const [, name] of source.matchAll(/\benv\.([A-Z][A-Z0-9_]*)\b/g)) {
        if (name) readers.set(name, [...(readers.get(name) ?? []), label]);
      }
    }
  };
  walk(root, "");
  return readers;
}

/**
 * The compose file the Quick Start tells users to download beside the
 * template. It reads variables of its own, such as the image tag, and docker
 * compose takes them from the same `.env`.
 */
const COMPOSE = fileURLToPath(
  new URL("../../../docker-compose.yml", import.meta.url),
);

/**
 * Every variable a compose file interpolates, as `$NAME` or `${NAME...}`.
 *
 * The file is parsed as YAML, and only string values are scanned, because
 * compose interpolates values and nothing else. So a comment never counts,
 * an inline one included, and every line of a block scalar does, a line that
 * starts with `#` included. A scan of raw lines gets both wrong.
 *
 * A name is any compose accepts, lower case included. `$$` is compose's
 * escape for a literal `$`, so the scan consumes it as a pair: `$$NAME` names
 * nothing, and `$$$NAME` is a `$` and then a variable.
 */
function composeVariables(text: string): Set<string> {
  const names = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      for (const [, name] of value.matchAll(
        /\$(?:\$|\{?([A-Za-z_][A-Za-z0-9_]*))/g,
      )) {
        if (name) names.add(name);
      }
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value !== null && typeof value === "object") {
      Object.values(value).forEach(visit);
    }
  };
  visit(parse(text));
  return names;
}

/**
 * Every variable `docker-compose.yml` interpolates, scanned out of the file
 * for the same reason the source is scanned.
 */
function variablesReadByCompose(): Set<string> {
  return composeVariables(readFileSync(COMPOSE, "utf-8"));
}

/** What the server's source reads, plus what the compose file reads. */
function variablesRead(): Map<string, string[]> {
  const readers = variablesReadFromSource();
  for (const name of variablesReadByCompose()) {
    readers.set(name, [...(readers.get(name) ?? []), "docker-compose.yml"]);
  }
  return readers;
}

const template = readFileSync(TEMPLATE, "utf-8");

/**
 * Variable names the template mentions, whether commented out or set. Lower
 * case is accepted, because a compose variable can be lower case.
 */
function documentedVariables(): Set<string> {
  return new Set(
    [...template.matchAll(/^#?([A-Za-z_][A-Za-z0-9_]*)=/gm)].flatMap(
      ([, name]) => (name ? [name] : []),
    ),
  );
}

/** The template's *active* settings, as a dotenv loader would read them. */
function activeSettings(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of template.split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match?.[1] !== undefined) env[match[1]] = match[2] ?? "";
  }
  return env;
}

describe(".env.example", () => {
  it("finds the variables docker-compose.yml reads", () => {
    // An empty scan would pass the next two assertions for every compose
    // variable.
    expect(variablesReadByCompose().size).toBeGreaterThan(0);
  });

  it("scans every compose variable form, and no escaped one", () => {
    // A name the scan misses is a variable the template need not document.
    const scanned = composeVariables(
      [
        `image: ghcr.io/\${ghcr_owner:-ljcl}/gaggiuino-mcp:\${TAG:-latest}`,
        `command: echo $PLAIN $_lead $$$AFTER_ESCAPE $$ESCAPED $\${ESCAPED_BRACED}`,
        `# \${COMMENTED_OUT}`,
        `environment: [IN_LIST=$IN_LIST]`,
      ].join("\n"),
    );
    expect([...scanned].sort()).toEqual([
      "AFTER_ESCAPE",
      "IN_LIST",
      "PLAIN",
      "TAG",
      "_lead",
      "ghcr_owner",
    ]);
  });

  it("scans what compose interpolates, not what a line holds", () => {
    // Compose never reads an inline comment, so a variable left there must
    // not keep a stale template entry passing. It does read a block scalar's
    // lines, and one that starts with `#` is still part of the value.
    const scanned = composeVariables(
      [
        `image: ghcr.io/ljcl/gaggiuino-mcp:latest # was \${INLINE_COMMENT}`,
        "entrypoint: |",
        `  # \${IN_BLOCK_SCALAR}`,
        "  serve",
      ].join("\n"),
    );
    expect([...scanned]).toEqual(["IN_BLOCK_SCALAR"]);
  });

  it("documents every variable the server or docker-compose.yml reads", () => {
    const documented = documentedVariables();
    const missing = [...variablesRead()]
      .filter(([name]) => !documented.has(name))
      .map(
        ([name, files]) =>
          `${name} (read by ${[...new Set(files)].join(", ")})`,
      );
    expect(missing).toEqual([]);
  });

  it("documents nothing the server or docker-compose.yml has stopped reading", () => {
    // The other drift direction: a variable removed from the code but left in
    // the template sends users to configure something that does nothing.
    const read = variablesRead();
    expect(
      [...documentedVariables()].filter((name) => !read.has(name)),
    ).toEqual([]);
  });

  it("keeps each example value alone on its line", () => {
    // A user uncomments an example to use it. Compose's dotenv parser keeps
    // the inner whitespace of an unquoted value, so a note after the value
    // becomes part of it: `4.0      the last line ...` is not an image tag.
    const examples = [
      ...template.matchAll(/^#[ \t]+([A-Z][A-Z0-9_]*)=(.*)$/gm),
    ].map(([line = "", , value = ""]) => ({ line, value: value.trim() }));
    expect(examples.length).toBeGreaterThan(0);
    expect(
      examples.filter(({ value }) => /\s/.test(value)).map(({ line }) => line),
    ).toEqual([]);
  });

  it("leaves the OAuth variables commented out rather than set", () => {
    // A placeholder MCP_PUBLIC_URL would be advertised as this server's
    // `resource` and every token minted against it would be rejected on
    // arrival.
    for (const name of ["MCP_PUBLIC_URL", "MCP_OAUTH_SECRET"]) {
      expect(template).toMatch(new RegExp(`^#${name}=`, "m"));
      expect(template).not.toMatch(new RegExp(`^${name}=`, "m"));
    }
  });

  it("ships a template that serves /mcp open with empty allowlists", () => {
    // Strict, so a key the config no longer has fails here. `toEqual` skips
    // keys whose value is `undefined`, which let a `token: undefined` line for
    // a field removed in 2.0.0 sit here checking nothing.
    expect(loadSecurityConfig(activeSettings())).toStrictEqual({
      allowedHosts: [],
      allowedOrigins: [],
      oauth: undefined,
    });
  });

  it("ships a template that parses to the documented server defaults", () => {
    // Not just valid — equal to the defaults the code itself declares, so the
    // template cannot quietly ship a different machine URL or port than the
    // one the root AGENTS.md advertises.
    expect(loadServerConfig(activeSettings())).toEqual({
      host: DEFAULT_HOST,
      machineUrl: DEFAULT_MACHINE_URL,
      port: DEFAULT_PORT,
    });
  });

  it("ships a template whose log level is the default", () => {
    expect(parseLogLevel(activeSettings().LOG_LEVEL)).toBe("info");
  });
});
