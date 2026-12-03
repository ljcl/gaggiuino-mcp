import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Everything the server loads at runtime is in its image.
 *
 * The image is not the workspace. `apps/server/Dockerfile` copies the server's
 * source, one script, and only part of `packages/shot-graph`: its built
 * `dist/` and four files from its `src/`. It installs the server's
 * dependencies and none of the package's. `.dockerignore` keeps the test
 * scaffolding out of the build context. Every other test runs in the full
 * workspace, so an import the image cannot satisfy passes them all. Only the
 * image smoke test in docker.yml finds it, after a build.
 *
 * So this test follows the imports from the image's entry points and checks
 * each file and package it reaches against the image. The COPY lines, the
 * ignore rules, the package exports and the dependency list are all read from
 * their files, never written down here, for the same reason as in
 * `rootInputs.test.ts`.
 *
 * A type-only import is skipped, because Bun removes it before the module
 * runs. A string literal that names a `@gaggiuino/shot-graph` subpath counts
 * as a load, because `server.ts` resolves the app's HTML that way.
 */
const SOURCE_ROOT = fileURLToPath(new URL("./", import.meta.url));
const PACKAGE_ROOT = resolve(SOURCE_ROOT, "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");
const SHOT_GRAPH = "@gaggiuino/shot-graph";

function readRepoFile(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf-8");
}

function repoPath(absolute: string): string {
  return relative(REPO_ROOT, absolute).split(sep).join("/");
}

const DOCKERFILE = readRepoFile("apps/server/Dockerfile");

/**
 * Written as a path that leaves the package, so `rootInputs.test.ts` finds it:
 * a root file this test reads must be a global dependency in turbo.json. The
 * shot-graph files it reads need no entry. They belong to a workspace
 * dependency, and turbo already hashes those into this package's tasks.
 */
const DOCKERIGNORE = readFileSync(
  fileURLToPath(new URL("../../../.dockerignore", import.meta.url)),
  "utf-8",
);

/** What the runner stage copies out of the build, as repo paths. */
const COPIED = [
  ...DOCKERFILE.matchAll(/^COPY --from=builder\s+\/app\/(\S+)\s+\.\/\1\s*$/gm),
].map(([, path]) => path ?? "");

/** The image's entry points: the server, and each script it copies. */
const ENTRY_POINTS = [
  ...[...DOCKERFILE.matchAll(/^CMD \["run","([^"]+)"\]/gm)].map(
    ([, path]) => path ?? "",
  ),
  ...COPIED.filter((path) => path.startsWith("apps/server/scripts/")),
];

/**
 * The `.dockerignore` rules, in order, as patterns over repo paths. The last
 * rule that matches a path decides, and a `!` rule puts a path back.
 */
const IGNORE_RULES = DOCKERIGNORE.split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"))
  .map((line) => {
    const keep = line.startsWith("!");
    const rule = keep ? line.slice(1) : line;
    const directory = rule.endsWith("/");
    const body = (directory ? rule.slice(0, -1) : rule)
      .split("**/")
      .map((part) =>
        part
          .split("*")
          .map((text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join("[^/]*"),
      )
      .join("(?:.*/)?");
    return { keep, pattern: new RegExp(`^${body}(?:/|$)`) };
  });

function ignored(path: string): boolean {
  let result = false;
  for (const { keep, pattern } of IGNORE_RULES) {
    if (pattern.test(path)) result = !keep;
  }
  return result;
}

/**
 * Whether the image holds a file. A built file is made inside the image, so
 * the ignore rules, which shape only the build context, do not apply to it.
 */
function inImage(path: string): boolean {
  const copied = COPIED.some(
    (entry) => path === entry || path.startsWith(`${entry}/`),
  );
  return copied && (path.split("/").includes("dist") || !ignored(path));
}

const shotGraphExports: Record<string, string> = JSON.parse(
  readRepoFile("packages/shot-graph/package.json"),
).exports;

const serverDependencies = Object.keys(
  JSON.parse(readRepoFile("apps/server/package.json")).dependencies,
);

/**
 * What a module loads when it runs: each import that is not type-only, then
 * each `@gaggiuino/shot-graph` subpath named in the code that is left.
 */
function importsOf(source: string): string[] {
  const specifiers: string[] = [];
  const code = source.replace(
    /^(?:import|export)\s+(type\s+)?(?:[^;]*?\sfrom\s+)?["']([^"']+)["']/gm,
    (_statement, typeOnly: string | undefined, specifier: string) => {
      if (typeOnly === undefined) specifiers.push(specifier);
      return "";
    },
  );
  for (const [, specifier] of code.matchAll(
    new RegExp(`"(${SHOT_GRAPH}/[^"]+)"`, "g"),
  )) {
    specifiers.push(specifier ?? "");
  }
  return specifiers;
}

function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return (
    specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)
  ).join("/");
}

/** A relative import's file: the path itself, or with `.ts` or `/index.ts`. */
function resolveRelative(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier);
  return [base, `${base}.ts`, join(base, "index.ts")].find(
    (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
  );
}

interface Closure {
  /** Each file the image loads, by repo path, with the files that load it. */
  files: Map<string, string[]>;
  /** Each installed package a file loads, with the files that load it. */
  packages: Map<string, string[]>;
  /** Imports that name nothing, as `importer: specifier`. */
  unresolved: string[];
}

function runtimeClosure(): Closure {
  const closure: Closure = {
    files: new Map(),
    packages: new Map(),
    unresolved: [],
  };
  const add = (map: Map<string, string[]>, key: string, by: string) => {
    const importers = map.get(key);
    if (importers === undefined) {
      map.set(key, [by]);
      return true;
    }
    if (!importers.includes(by)) importers.push(by);
    return false;
  };

  const queue = ENTRY_POINTS.map((path) => join(REPO_ROOT, path));
  for (const path of queue) add(closure.files, repoPath(path), "(entry)");

  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (!file.endsWith(".ts")) continue;
    const importer = repoPath(file);

    for (const specifier of importsOf(readFileSync(file, "utf-8"))) {
      let target: string | undefined;
      if (specifier.startsWith(".")) {
        target = resolveRelative(file, specifier);
      } else if (specifier.startsWith(`${SHOT_GRAPH}/`)) {
        const exported =
          shotGraphExports[`./${specifier.slice(SHOT_GRAPH.length + 1)}`];
        if (exported !== undefined) {
          target = join(REPO_ROOT, "packages", "shot-graph", exported);
        }
      } else if (/^(node|bun):/.test(specifier)) {
        continue;
      } else {
        add(closure.packages, packageName(specifier), importer);
        continue;
      }

      if (target === undefined) {
        closure.unresolved.push(`${importer}: ${specifier}`);
      } else if (add(closure.files, repoPath(target), importer)) {
        queue.push(target);
      }
    }
  }
  return closure;
}

describe("what the server loads at runtime is in its image", () => {
  const closure = runtimeClosure();

  it("finds the loads it guards", () => {
    // An empty walk would pass every assertion below.
    expect(ENTRY_POINTS).toContain("apps/server/src/index.ts");
    expect([...closure.files.keys()]).toEqual(
      expect.arrayContaining([
        "apps/server/src/server.ts",
        "packages/shot-graph/dist/app.html",
        "packages/shot-graph/src/collapse.ts",
        "packages/shot-graph/src/scaling.ts",
      ]),
    );
    expect([...closure.packages.keys()]).toContain("zod");
  });

  it("resolves every import", () => {
    expect(closure.unresolved).toEqual([]);
  });

  it.each([...closure.files])("%s is in the image", (file, importers) => {
    expect(
      inImage(file),
      `${importers.join(", ")} load ${file}, and the image does not hold it. The Dockerfile's COPY lines or .dockerignore leave it out.`,
    ).toBe(true);
  });

  it.each([...closure.packages])(
    "%s is installed in the image",
    (name, importers) => {
      // The image empties the workspace packages' dependency lists, so only
      // the server's own dependencies are installed, and only for its code.
      const fromServer = importers.every((importer) =>
        importer.startsWith("apps/server/"),
      );
      expect(
        fromServer && serverDependencies.includes(name),
        `${importers.join(", ")} import ${name}. The image installs only the dependencies in apps/server/package.json, and none of a workspace package's.`,
      ).toBe(true);
    },
  );
});
