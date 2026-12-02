import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { runScript, STACK_FRAME } from "./run-script";

/**
 * `bun run fake-machine` when it cannot start. The routes and payloads are
 * tested in `apps/server/src/fakeMachine.test.ts`. This file covers only what
 * the listener adds: a clear message and exit status 1, not a stack trace.
 */

/** Hold a free port on every IPv4 interface, as another program would. The
 *  fake binds every interface too, so the two collide. */
function holdPort(): Promise<{ port: number; release: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "0.0.0.0", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("the held socket has no port"));
        return;
      }
      resolve({
        port: address.port,
        release: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

describe("scripts/fake-machine.ts", () => {
  it("names the port and the fix when the port is in use", async () => {
    const held = await holdPort();
    try {
      const run = await runScript("fake-machine.ts", [
        "--port",
        String(held.port),
      ]);
      expect(run.stderr).toContain(`Port ${held.port} is already in use`);
      expect(run.stderr).toContain("--port N");
      expect(run.stderr).not.toMatch(STACK_FRAME);
      expect(run.status).toBe(1);
    } finally {
      await held.release();
    }
  });

  it("refuses a port outside 1-65535 before it binds anything", async () => {
    const run = await runScript("fake-machine.ts", ["--port", "0"]);
    expect(run.stderr).toContain("Invalid --port: 0");
    expect(run.status).toBe(1);
  });
});
