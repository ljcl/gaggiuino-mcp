import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type App } from "@modelcontextprotocol/ext-apps";
import { build, type Plugin, type Rolldown } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod/mini";
import { extAppsZodShim } from "./mcp-app";

/**
 * The build's working directory, with no zod in reach. A bare import inside a
 * `\0` module resolves from the working directory, and the real build runs in
 * packages/shot-graph, which does not depend on zod directly. This directory
 * makes the test fail the same way the real build would.
 */
const cwd = mkdtempSync(join(tmpdir(), "ext-apps-zod-shim-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

/** The entry has a path in this package, so its own imports resolve from here. */
const ENTRY = join(import.meta.dirname, "entry.js");

const APP_ENTRY = 'export { App } from "@modelcontextprotocol/ext-apps";';

/**
 * The entry the shot graph imports. It is a separate bundle in ext-apps, with
 * its own copy of the dynamic import, so the shim has to match it too.
 */
const REACT_ENTRY =
  'export { useApp } from "@modelcontextprotocol/ext-apps/react";';

const ENTRIES = [
  ["ext-apps", APP_ENTRY],
  ["ext-apps/react", REACT_ENTRY],
] as const;

/** Builds `code` into one ES chunk, with dynamic imports inlined as the single-file build does. */
async function bundle(
  code: string,
  plugins: Plugin[],
): Promise<Rolldown.OutputChunk> {
  const entry: Plugin = {
    name: "test-entry",
    enforce: "pre",
    resolveId: (id) => (id === ENTRY ? ENTRY : null),
    load: (id) => (id === ENTRY ? code : null),
  };
  const result = await build({
    configFile: false,
    logLevel: "silent",
    root: cwd,
    plugins: [entry, ...plugins],
    build: {
      write: false,
      minify: false,
      rollupOptions: {
        input: ENTRY,
        cwd,
        preserveEntrySignatures: "exports-only",
        output: { codeSplitting: false },
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunks = outputs.flatMap((out) =>
    "output" in out ? out.output.filter((file) => file.type === "chunk") : [],
  );
  expect(chunks).toHaveLength(1);
  return chunks[0] as Rolldown.OutputChunk;
}

/** Runs a built chunk as an ES module. */
async function run<T>(chunk: Rolldown.OutputChunk, name: string): Promise<T> {
  const file = join(cwd, `${name}.mjs`);
  writeFileSync(file, chunk.code);
  return import(/* @vite-ignore */ pathToFileURL(file).href);
}

/** zod's locale modules in a chunk, except the English default. */
function foreignLocales(chunk: Rolldown.OutputChunk): string[] {
  return chunk.moduleIds.filter(
    (id) => /\/zod\/v4\/locales\//.test(id) && !/\/(index|en)\.js$/.test(id),
  );
}

// Each test runs a real Vite build: about half a second alone, and several
// seconds on a loaded runner, past vitest's 5 s default.
describe("extAppsZodShim", { timeout: 30_000 }, () => {
  it.each(ENTRIES)(
    "is needed: without it, %s inlines every zod locale",
    async (_name, entry) => {
      // If this fails, ext-apps no longer imports zod dynamically, and the
      // shim can go.
      const chunk = await bundle(entry, []);
      expect(foreignLocales(chunk).length).toBeGreaterThan(40);
    },
  );

  it.each(ENTRIES)(
    "keeps every locale but English out of the %s bundle",
    async (_name, entry) => {
      const chunk = await bundle(entry, [extAppsZodShim()]);
      expect(foreignLocales(chunk)).toEqual([]);
    },
  );

  it("still converts the schema of a tool the app registers", async () => {
    const built = await run<{ App: typeof App }>(
      await bundle(APP_ENTRY, [extAppsZodShim()]),
      "app",
    );
    const app = new built.App({ name: "test", version: "1.0.0" });
    // A zod/mini schema has no `~standard.jsonSchema`, so ext-apps takes the
    // dynamic import path to convert it.
    app.registerTool(
      "echo",
      { inputSchema: z.object({ text: z.string() }) },
      async () => ({ content: [] }),
    );
    const listTools = app.onlisttools;
    if (!listTools) throw new Error("registerTool set no tools/list handler");
    const { tools } = await listTools(
      {},
      {} as Parameters<typeof listTools>[1],
    );
    expect(tools[0]?.inputSchema).toMatchObject({
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    });
  });

  it("leaves a dynamic import of zod from outside ext-apps alone", async () => {
    const { loadZod } = await run<{
      loadZod: () => Promise<typeof import("zod/v4")>;
    }>(
      await bundle('export const loadZod = () => import("zod/v4");', [
        extAppsZodShim(),
      ]),
      "own",
    );
    const { z: full } = await loadZod();
    expect(typeof full.object).toBe("function");
  });
});
