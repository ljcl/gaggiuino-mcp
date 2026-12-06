import { describe, expect, it } from "vitest";
import { TEST_PASSPHRASE, TEST_PASSPHRASE_HASH } from "./__fixtures__";
import { createPassphraseQueue, MAX_QUEUED_CHECKS } from "./passphraseQueue";

/**
 * The checks are stubbed, so each test decides when each one settles. Only
 * the first test runs real scrypt, to pin the default.
 */

/** A check that settles when the test says so, and records that it started. */
function controlledChecks() {
  const started: string[] = [];
  const settle = new Map<string, (verdict: boolean | Error) => void>();
  return {
    settle(passphrase: string, verdict: boolean | Error) {
      settle.get(passphrase)?.(verdict);
    },
    started,
    verify(passphrase: string): Promise<boolean> {
      started.push(passphrase);
      return new Promise((resolve, reject) => {
        settle.set(passphrase, (verdict) =>
          verdict instanceof Error ? reject(verdict) : resolve(verdict),
        );
      });
    },
  };
}

/** Let every pending promise callback run. */
async function drain(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe("createPassphraseQueue", () => {
  it("checks with the real verifier by default", async () => {
    const queue = createPassphraseQueue();
    expect(await queue.check(TEST_PASSPHRASE, TEST_PASSPHRASE_HASH)).toBe(
      "match",
    );
    expect(await queue.check("wrong", TEST_PASSPHRASE_HASH)).toBe("mismatch");
  });

  it("runs one check at a time, in the order they arrived", async () => {
    // Async scrypt runs on several worker threads at once. One at a time is
    // what holds a crowd of guesses to one thread's pace.
    const checks = controlledChecks();
    const queue = createPassphraseQueue({ verify: checks.verify });

    const first = queue.check("a", "hash");
    const second = queue.check("b", "hash");
    const third = queue.check("c", "hash");
    await drain();
    expect(checks.started).toEqual(["a"]);

    checks.settle("a", false);
    expect(await first).toBe("mismatch");
    await drain();
    expect(checks.started).toEqual(["a", "b"]);

    checks.settle("b", true);
    expect(await second).toBe("match");
    await drain();
    checks.settle("c", false);
    expect(await third).toBe("mismatch");
  });

  it("answers busy at once when the queue is full, without a check", async () => {
    const checks = controlledChecks();
    const queue = createPassphraseQueue({
      maxQueued: 2,
      verify: checks.verify,
    });

    const first = queue.check("a", "hash");
    const second = queue.check("b", "hash");
    expect(await queue.check("c", "hash")).toBe("busy");
    await drain();
    expect(checks.started).not.toContain("c");

    // A finished check frees its place.
    checks.settle("a", false);
    await first;
    const third = queue.check("d", "hash");
    checks.settle("b", false);
    await second;
    await drain();
    checks.settle("d", true);
    expect(await third).toBe("match");
  });

  it("holds MAX_QUEUED_CHECKS by default", async () => {
    const checks = controlledChecks();
    const queue = createPassphraseQueue({ verify: checks.verify });
    const held = Array.from({ length: MAX_QUEUED_CHECKS }, (_, index) =>
      queue.check(String(index), "hash"),
    );
    expect(await queue.check("one too many", "hash")).toBe("busy");
    for (let index = 0; index < MAX_QUEUED_CHECKS; index += 1) {
      await drain();
      checks.settle(String(index), false);
    }
    expect(await Promise.all(held)).toEqual(
      Array.from({ length: MAX_QUEUED_CHECKS }, () => "mismatch"),
    );
  });

  it("keeps going after a check that throws", async () => {
    // A check that throws must not stop every check behind it. The consent
    // page would then answer nothing until a restart.
    const checks = controlledChecks();
    const queue = createPassphraseQueue({
      maxQueued: 1,
      verify: checks.verify,
    });

    const broken = queue.check("a", "hash");
    await drain();
    checks.settle("a", new Error("scrypt failed"));
    await expect(broken).rejects.toThrow("scrypt failed");

    const next = queue.check("b", "hash");
    await drain();
    checks.settle("b", true);
    expect(await next).toBe("match");
  });
});
