import { verifyPassphrase } from "./passphrase";

/**
 * The consent POST's passphrase checks, run one at a time.
 *
 * Each check costs ~36 ms of scrypt, and the server pays it, not the caller.
 * `verifyPassphrase` keeps that cost off the event loop. This queue bounds how
 * much of it a crowd of callers can buy at once (#252):
 *
 * - **One check runs at a time.** So scrypt uses one worker thread however
 *   many requests arrive. Without the queue, async scrypt runs on several
 *   worker threads at once (measured: twenty checks finished four at a time).
 *   That multiplies the guessing rate, and it takes every core from the event
 *   loop.
 * - **At most `MAX_QUEUED_CHECKS` are held.** The next one is answered "busy"
 *   at once, with no check. Without a cap, a flood would grow the queue, and
 *   the wait in it, without limit.
 *
 * Every caller shares the queue, named or not. Behind Tailscale Funnel no
 * caller is named, and behind a proxy that appends to `x-forwarded-for` a
 * caller names itself, so a per-caller queue would separate nothing. A named
 * caller that the rate limiter has blocked gets its 429 before it reaches the
 * queue.
 *
 * The cost is stated so it is a decision. A full queue is a bucket a stranger
 * can fill, so it can refuse the owner's correct passphrase. It differs from
 * the lock it replaced in what it takes to keep it full. The queue holds no
 * memory of past requests: it empties as checks finish, so a stranger must
 * send checks faster than scrypt finishes them, about 25 a second, for as
 * long as the refusal is to last. That is a flood, and the owner sees a page
 * that asks them to submit again. The lock needed ten requests, then one
 * every 90 seconds, and it lasted fifteen minutes.
 */

/**
 * How many checks the queue holds, the running one included.
 *
 * A full queue drains in about a second at ~36 ms a check, and in a few
 * seconds on a small board. So the caller at the back still gets its page
 * promptly, and a flood keeps at most this many requests waiting on scrypt.
 */
export const MAX_QUEUED_CHECKS = 32;

export type CheckVerdict = "busy" | "match" | "mismatch";

export interface PassphraseQueue {
  /**
   * Check a passphrase when its turn comes, or answer `"busy"` at once when
   * the queue is full.
   */
  check(passphrase: string, stored: string): Promise<CheckVerdict>;
}

export interface PassphraseQueueOptions {
  maxQueued?: number;
  /** Test seam: the check to run. A test controls when each one settles. */
  verify?: (passphrase: string, stored: string) => Promise<boolean>;
}

export function createPassphraseQueue({
  maxQueued = MAX_QUEUED_CHECKS,
  verify = verifyPassphrase,
}: PassphraseQueueOptions = {}): PassphraseQueue {
  let queued = 0;
  // The check the next one waits for. It never rejects, so one check that
  // throws cannot stop the checks behind it.
  let tail: Promise<unknown> = Promise.resolve();

  return {
    async check(passphrase, stored) {
      if (queued >= maxQueued) return "busy";
      queued += 1;
      const turn = tail.then(() => verify(passphrase, stored));
      tail = turn.catch(() => undefined);
      try {
        return (await turn) ? "match" : "mismatch";
      } finally {
        queued -= 1;
      }
    },
  };
}
