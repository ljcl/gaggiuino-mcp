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

/** Whether the OS refuses port 80 to this process, as Linux does to a user
 *  that is not root. Root, macOS and some containers allow it, and a port in
 *  use fails another way. There the refusal cannot be caused, so its test
 *  skips. The script runs as the same user, so it gets the same answer. */
function refusesPort80(): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "EACCES"),
    );
    server.listen(80, "0.0.0.0", () => server.close(() => resolve(false)));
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

  it("names the fix when the OS refuses a low port", async (context) => {
    if (!(await refusesPort80())) context.skip();
    const run = await runScript("fake-machine.ts", ["--port", "80"]);
    expect(run.stderr).toContain("Port 80 needs elevated privileges");
    expect(run.stderr).toContain("--port 1024 or higher");
    expect(run.stderr).not.toMatch(STACK_FRAME);
    expect(run.status).toBe(1);
  });

  it("refuses a port outside 1-65535 before it binds anything", async () => {
    const run = await runScript("fake-machine.ts", ["--port", "0"]);
    expect(run.stderr).toContain("Invalid --port: 0");
    expect(run.status).toBe(1);
  });
});
