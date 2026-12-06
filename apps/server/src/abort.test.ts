import { describe, expect, it, vi } from "vitest";
import { linkAbort } from "./abort";

describe("linkAbort", () => {
  it("aborts the target with the reason of the source that aborted", () => {
    const first = new AbortController();
    const second = new AbortController();
    const target = new AbortController();
    linkAbort(target, first.signal, undefined, second.signal);

    second.abort("second gave up");

    expect(target.signal.aborted).toBe(true);
    expect(target.signal.reason).toBe("second gave up");
  });

  it("aborts at once for a source that has already aborted", () => {
    // A call that arrives after the server began to stop must not wait for
    // an abort event that has already fired.
    const source = new AbortController();
    source.abort("already gone");
    const target = new AbortController();

    linkAbort(target, source.signal);

    expect(target.signal.reason).toBe("already gone");
  });

  it("leaves no listener behind once unlinked", () => {
    // The server's stop signal lives as long as the process. If each call
    // left a listener on it, the process would hold one per call it served.
    const source = new AbortController();
    const remove = vi.spyOn(source.signal, "removeEventListener");
    const target = new AbortController();

    const unlink = linkAbort(target, source.signal);
    unlink();
    source.abort("too late");

    expect(remove).toHaveBeenCalledTimes(1);
    expect(target.signal.aborted).toBe(false);
  });
});
