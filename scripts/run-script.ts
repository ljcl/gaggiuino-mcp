/**
 * Test helper: run a root script as a real `bun` process and collect what it
 * printed. The script tests use it because a stack trace and an exit status
 * exist only at the process boundary.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export interface ScriptRun {
  /** Exit status, or `null` when the timeout killed the process. */
  status: number | null;
  stdout: string;
  stderr: string;
}

/** A frame of an uncaught error's stack trace, as Bun prints it. */
export const STACK_FRAME = /^\s+at /m;

export function runScript(script: string, args: string[]): Promise<ScriptRun> {
  const path = fileURLToPath(new URL(script, import.meta.url));
  return new Promise((resolve, reject) => {
    // The timeout turns a script that starts and keeps running, which is the
    // failure some of these tests look for, into a failed test, not a hang.
    const child = spawn("bun", [path, ...args], { timeout: 20_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf-8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stderr, stdout }));
  });
}
