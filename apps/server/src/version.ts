/**
 * The released version. It is advertised as `serverInfo.version` on
 * `server/discover` and on every result's `_meta`, and in the `/health` payload.
 *
 * release-please rewrites the literal below on every release: the
 * `x-release-please-version` annotation is wired up as a `generic` extra-file in
 * `release-please-config.json`, so the release PR that bumps root
 * `package.json` bumps this line in the same commit.
 *
 * It is a compile-time constant rather than a read of `package.json` on
 * purpose. The distroless runner has no shell and a pruned workspace tree, so a
 * runtime file read would be one more path assumption to get wrong for no gain
 * — and `version.test.ts` asserts this literal still matches root
 * `package.json`, which is the manifest release-please actually tracks. If the
 * annotation ever stops firing, that test fails instead of the advertised
 * version quietly freezing at whatever version last shipped.
 */
export const SERVER_VERSION = "6.1.0"; // x-release-please-version

/**
 * The server name advertised in `serverInfo`. The MCP registry's key is
 * `server.json`'s namespaced `name`, and this is its last segment.
 */
export const SERVER_NAME = "gaggiuino-mcp";

/**
 * Everything `serverInfo` carries — on `server/discover` and on every result's
 * `_meta`. `title` is what a host shows a person, `name` stays the stable key.
 * `websiteUrl` repeats `server.json`'s, and `version.test.ts` holds the two
 * equal so the registry and the server cannot point at different pages.
 */
export const SERVER_INFO = {
  name: SERVER_NAME,
  title: "Gaggiuino Espresso",
  version: SERVER_VERSION,
  websiteUrl: "https://github.com/ljcl/gaggiuino-mcp#readme",
};
