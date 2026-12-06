import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Turbo hashes the files of this package, and nothing outside it. A test here
 * that reads a file at the repo root replays a cached pass after that file
 * changes, locally and in CI, which now keeps its turbo cache between runs.
 * `version.test.ts` reads the root package.json and server.json, and
 * `envExample.test.ts` reads .env.example (#250) and docker-compose.yml.
 *
 * So each file outside the package that the source reads must be a global
 * dependency in the root turbo.json. A `$TURBO_ROOT$/...` task input is not
 * enough: it moves the hash, but `turbo run --affected` ignores it, so a PR
 * that edits only that file would not run this package's tests at all.
 *
 * The list is scanned out of the source, never written down, for the same
 * reason as in `envExample.test.ts`. The scan finds every relative path
 * literal that leaves the package, which is how each of these reads is
 * written.
 *
 * This file is left out of the scan. It reads turbo.json, but only the
 * `globalDependencies` list, and turbo puts that list in every task's hash.
 */
const SOURCE_ROOT = fileURLToPath(new URL("./", import.meta.url));
const PACKAGE_ROOT = resolve(SOURCE_ROOT, "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");
const THIS_FILE = fileURLToPath(import.meta.url);

/** Repo-relative path of each file outside the package, with its readers. */
function readsOutsideThePackage(): Map<string, string[]> {
  const reads = new Map<string, string[]>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.name.endsWith(".ts") || path === THIS_FILE) continue;
      const source = readFileSync(path, "utf-8");
      for (const [, literal] of source.matchAll(
        /["'`](\.\.\/[^"'`\s]*)["'`]/g,
      )) {
        if (literal === undefined) continue;
        const target = resolve(dirname(path), literal);
        const fromPackage = relative(PACKAGE_ROOT, target);
        if (fromPackage !== ".." && !fromPackage.startsWith(`..${sep}`)) {
          continue;
        }
        const file = relative(REPO_ROOT, target).split(sep).join("/");
        const reader = relative(SOURCE_ROOT, path).split(sep).join("/");
        const readers = reads.get(file) ?? [];
        if (!readers.includes(reader)) reads.set(file, [...readers, reader]);
      }
    }
  };
  walk(SOURCE_ROOT);
  return reads;
}

const turbo: { globalDependencies?: string[] } = JSON.parse(
  readFileSync(join(REPO_ROOT, "turbo.json"), "utf-8"),
);

describe("files the server's source reads outside its package", () => {
  const reads = readsOutsideThePackage();

  it("finds the reads it guards", () => {
    // An empty scan would pass every assertion below.
    expect(reads.size).toBeGreaterThan(0);
  });

  it.each([...reads])(
    "%s is a global dependency in turbo.json",
    (file, readers) => {
      expect(
        turbo.globalDependencies,
        `${readers.join(", ")} read ${file}. Add it to globalDependencies in the root turbo.json, or turbo replays a cached pass after it changes.`,
      ).toContain(file);
    },
  );
});
