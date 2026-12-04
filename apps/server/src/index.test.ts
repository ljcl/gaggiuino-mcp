import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * `index.ts` is bootstrap only and outside the coverage set, so this runs it
 * as a real process. It needs Bun to run the file at all, so the Node coverage
 * pass skips it and the Bun pass (`bun run test`) runs it.
 */
const INDEX = fileURLToPath(new URL("./index.ts", import.meta.url));

/** One stderr line as a log record, or `undefined` if it is not one. */
function parseRecord(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Record<string, unknown>;
    return typeof record.event === "string" ? record : undefined;
  } catch {
    return undefined;
  }
}

describe.skipIf(typeof Bun === "undefined")("index.ts", () => {
  it("logs one record and exits 1 when the port is already in use", async () => {
    // Another process holds the port. Here that is this test, which is the
    // same clash as a second server or another service on the host.
    const held = Bun.serve({
      fetch: () => new Response(),
      hostname: "127.0.0.1",
      port: 0,
    });
    try {
      const child = Bun.spawn([process.execPath, "--no-env-file", INDEX], {
        // Only what the server reads. `--no-env-file` and the bare
        // environment keep a developer's apps/server/.env out of it.
        env: {
          GAGGIUINO_URL: "http://gaggiuino.local",
          HOME: process.env.HOME,
          HOST: "127.0.0.1",
          PATH: process.env.PATH,
          PORT: String(held.port),
        },
        stderr: "pipe",
        stdout: "ignore",
      });
      const [exitCode, stderr] = await Promise.all([
        child.exited,
        new Response(child.stderr).text(),
      ]);

      expect(exitCode).toBe(1);
      // Every line is a record. Bun's own report of the failure is a
      // source excerpt and a stack trace, which a log pipeline that filters
      // on `event` never shows.
      const lines = stderr.split("\n").filter((line) => line.trim() !== "");
      expect(lines.filter((line) => !parseRecord(line))).toStrictEqual([]);
      const records = lines.flatMap<Record<string, unknown>>(
        (line) => parseRecord(line) ?? [],
      );
      const failures = records.filter(
        (record) => record.event === "server.listen_failed",
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        code: "EADDRINUSE",
        host: "127.0.0.1",
        level: "error",
        port: held.port,
      });
      expect(String(failures[0]?.message)).toContain(`PORT=${held.port}`);
      expect(
        records.some((record) => record.event === "server.listening"),
      ).toBe(false);
    } finally {
      held.stop(true);
    }
  }, 30_000);
});
