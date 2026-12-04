/**
 * Abort `target` when any of `sources` aborts, with that source's reason.
 * Returns the function that removes the link.
 *
 * `AbortSignal.any` does the same job, but it gives no way to remove the link.
 * A source that lives as long as the server, like the signal that aborts when
 * the server stops, would then keep a reference to one signal for each call it
 * ever served. Here each caller removes its listeners when it is done, so a
 * long-lived source holds nothing.
 */
export function linkAbort(
  target: AbortController,
  ...sources: Array<AbortSignal | undefined>
): () => void {
  const linked: Array<[AbortSignal, () => void]> = [];
  for (const source of sources) {
    if (source === undefined) continue;
    if (source.aborted) {
      target.abort(source.reason);
      continue;
    }
    const abort = () => target.abort(source.reason);
    source.addEventListener("abort", abort, { once: true });
    linked.push([source, abort]);
  }
  return () => {
    for (const [source, abort] of linked) {
      source.removeEventListener("abort", abort);
    }
  };
}
