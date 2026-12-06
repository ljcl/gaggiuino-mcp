import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type UserConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const EXT_APPS_PATH = /\/node_modules\/@modelcontextprotocol\/ext-apps\//;
const ZOD_SHIM_PREFIX = "\0ext-apps-zod-shim:";

/**
 * Stops ext-apps' one dynamic `import("zod/v4")` from inlining all of zod.
 *
 * ext-apps 1.7.5 lists the tools an app registers with `app.registerTool`.
 * When a tool's schema has no `~standard.jsonSchema` (a zod/mini schema, for
 * example), it runs `await import("zod/v4")` and calls only `z.toJSONSchema`.
 * The shot graph registers no tools, so the path never runs here. But a
 * dynamic import needs the complete module namespace, and the single-file build
 * inlines dynamic imports. So nothing in zod can be tree-shaken: every locale
 * and all of JSON Schema conversion go into `app.html`, about a quarter of it.
 *
 * This plugin sends that one import to a virtual module that exports
 * `z = { toJSONSchema }`. The conversion still works, so an app that registers
 * a tool keeps a working `tools/list`. The rest of zod tree-shakes as usual.
 * Static imports of `zod/v4` are not touched: ext-apps builds its own message
 * schemas with them. `enforce: "pre"` is needed because Vite's own resolver
 * would otherwise resolve `zod/v4` first.
 *
 * The shim names zod by its resolved path, never by the bare `zod/v4`. A bare
 * specifier inside a `\0` module resolves from the working directory, not from
 * ext-apps. packages/shot-graph does not depend on zod, so its build fails.
 *
 * If ext-apps changes the specifier, this plugin stops matching and the bundle
 * grows back by about 290 kB. `scripts/bundle-size.ts` fails on that.
 * `mcp-app.test.ts` fails first if ext-apps stops importing zod dynamically,
 * and then this plugin can go.
 */
export function extAppsZodShim(): Plugin {
  return {
    name: "gaggiuino:ext-apps-zod-shim",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (
        source !== "zod/v4" ||
        options.kind !== "dynamic-import" ||
        importer === undefined ||
        !EXT_APPS_PATH.test(importer)
      ) {
        return null;
      }
      const zod = await this.resolve(source, importer, { skipSelf: true });
      return zod ? `${ZOD_SHIM_PREFIX}${zod.id}` : null;
    },
    load(id) {
      if (!id.startsWith(ZOD_SHIM_PREFIX)) return null;
      const zod = JSON.stringify(id.slice(ZOD_SHIM_PREFIX.length));
      return `import { toJSONSchema } from ${zod};\nexport const z = { toJSONSchema };\n`;
    },
  };
}

/**
 * Shared Vite config for Gaggiuino MCP Apps.
 *
 * When the INPUT environment variable is set, builds the given HTML entry as
 * a single-file bundle suitable for serving as an MCP `ui://` resource.
 * Otherwise acts as a plain React dev config.
 *
 * @param outDir - Build output directory, relative to the consuming package
 */
export function mcpAppConfig(outDir: string): UserConfig {
  const INPUT = process.env.INPUT;
  return defineConfig({
    plugins: [react(), ...(INPUT ? [extAppsZodShim(), viteSingleFile()] : [])],
    build: INPUT
      ? {
          rollupOptions: { input: INPUT },
          outDir,
          emptyOutDir: false,
        }
      : {},
  }) as UserConfig;
}
