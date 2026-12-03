/**
 * How this server describes an expected failure to whoever asked.
 *
 * Most of it is the failure classes raised at the upstream (Gaggiuino machine)
 * boundary: the tool dispatcher turns each of these into an `isError` tool
 * result whose text tells the model what to do next, rather than letting an
 * opaque message escape to the host. `ReadAbortedError` and `UnusableIdError`
 * are raised at the same boundary but are about the caller, not the machine.
 * Anything not in this file is treated as a programmer error and surfaces as a
 * generic failure.
 *
 * `formatFieldIssues` is the other kind — a caller sent bad arguments rather
 * than the machine misbehaving — and lives here because it answers the same
 * question: what does the text say.
 */

import { type z } from "zod";

/**
 * Render a zod validation failure as an indented list of `field: problem`
 * lines.
 *
 * Shared by the two surfaces that validate caller-supplied arguments — the tool
 * dispatcher and the prompt renderer — which want the same list of offending
 * fields under different prose, since the advice for a model calling a tool
 * ("check the input schema") is not the advice for a user invoking a prompt.
 */
export function formatFieldIssues(error: z.ZodError): string {
  return error.issues
    .map(
      (issue) =>
        `  - ${issue.path.join(".") || "(arguments)"}: ${issue.message}`,
    )
    .join("\n");
}

/** The machine could not be reached at all: DNS, connection refused, timeout. */
export class UpstreamUnreachableError extends Error {
  constructor(
    readonly attempts: number,
    /**
     * The network error in the runtime's words. It goes to the `tool.call`
     * record and to `/health`, not to the model: `describeUpstreamError`
     * leaves it out.
     */
    readonly reason: string,
    /**
     * True when the last attempt failed because the host name in
     * `GAGGIUINO_URL` did not resolve to an address. No request left this
     * server in that case, so the advice is about the URL, not the machine.
     */
    readonly nameNotResolved = false,
  ) {
    super(`Failed to connect after ${attempts} attempts: ${reason}`);
    this.name = "UpstreamUnreachableError";
  }
}

/** The machine answered, but with a non-2xx status. */
export class UpstreamHttpError extends Error {
  constructor(
    readonly status: number,
    readonly statusText: string,
    readonly path: string,
    /**
     * The machine's own explanation, when it sent one.
     *
     * `POST /api/profile` answers a rejected profile with a plain-text reason
     * (`docs/upstream/rest-api.md` L96: 422 for bad or incomplete JSON, 500 if
     * it could not be persisted), and that reason is the only thing telling a
     * caller which field to fix. Never interpreted here. `describeUpstreamError`
     * quotes it only for a 501, where the status alone tells the user nothing.
     * Its other branches leave it out, because their text is embedded verbatim
     * into `list_profiles` output and asserted on. The tools that can act on it
     * read it directly.
     */
    readonly detail?: string,
  ) {
    super(`HTTP ${status}: ${statusText}`);
    this.name = "UpstreamHttpError";
  }
}

/** The machine answered 2xx with a body that does not match its documented shape. */
export class MalformedUpstreamError extends Error {
  constructor(
    readonly path: string,
    readonly detail: string,
    /**
     * True when a body that did not parse was not labelled as JSON either: an
     * HTML page, plain text, or unlabelled markup. The machine labels every
     * answer `application/json` (`docs/upstream/rest-api.md` L536). So such a
     * body more likely came from a different device on the machine's address.
     * A body labelled JSON that does not parse is the machine's own, and keeps
     * the firmware advice.
     */
    readonly foreign = false,
  ) {
    super(`Malformed response from ${path}: ${detail}`);
    this.name = "MalformedUpstreamError";
  }
}

/**
 * A read stopped because its caller stopped waiting: the client went away, or
 * this server is stopping.
 *
 * Not a fact about the machine, so it is not an upstream failure. The client
 * does not retry it, does not record the machine as unreachable, and does not
 * start the fail-fast window. `describeUpstreamError` returns `null` for it, so
 * a tool that answers anyway when the machine cannot be read throws it on
 * instead. The dispatcher answers it with `describeAborted`.
 *
 * A write is stopped with this error only before it is sent, so nothing has
 * reached the machine. Once its request has left it is never stopped: nobody
 * could then tell whether the machine acted on it.
 */
export class ReadAbortedError extends Error {
  constructor(
    readonly path: string,
    /** Why the caller stopped waiting, for the log and the text. */
    readonly reason: string,
  ) {
    super(`Read of ${path} aborted: ${reason}`);
    this.name = "ReadAbortedError";
  }
}

/**
 * An id the client will not put into a request path. No request was sent.
 *
 * The client encodes every id it puts into a path, so `/`, `?` and `#` stay
 * inside one segment. Encoding leaves `.` as it is, and a URL resolves the dot
 * segments `.` and `..`: `/api/shots/..` is a request for `/api/`. An empty id
 * names the collection, not one member of it. And `encodeURIComponent` cannot
 * encode a string that is not well-formed Unicode. So the client refuses all
 * of these before any request, with this error.
 *
 * A shot id of `latest` is refused too. It is one segment, but
 * `/api/shots/latest` is the latest-id pointer, not a shot.
 *
 * It says nothing about whether the machine is up, so it does not touch
 * `/health` or the fail-fast window. Ids stay opaque otherwise: the client does
 * not check that an id is a number.
 */
export class UnusableIdError extends Error {
  constructor(
    readonly kind: "profile" | "shot",
    readonly id: string,
  ) {
    super(`'${id}' cannot be a ${kind} id in a request path`);
    this.name = "UnusableIdError";
  }
}

/**
 * The text for a call whose read was aborted.
 *
 * A client that went away never reads it. A client whose call was cut short
 * because this server is stopping does. Nothing was changed on the machine:
 * every write tool does its reads before its write, and a write checks the
 * signal only before it is sent.
 */
export function describeAborted(error: ReadAbortedError): string {
  return `The call stopped before the machine answered: ${error.reason}. Nothing was changed on the machine. If the answer is still needed, call the tool again in a moment.`;
}

/**
 * Pull the shot id back out of a `/api/shots/<id>` path, if that is what it is.
 *
 * The client encodes the id into the path, so this decodes it. The text then
 * names the id as the caller sent it: `../settings`, not `..%2Fsettings`.
 */
function shotIdFromPath(path: string): string | undefined {
  const match = path.match(/^\/api\/shots\/([^/]+)$/);
  if (match?.[1] === undefined || match[1] === "latest") return undefined;
  return decodeURIComponent(match[1]);
}

/**
 * Pull the profile id back out of a `/api/profile-select/<id>` path so the 404
 * text addresses the missing id instead of reading as a firmware problem.
 */
function profileIdFromPath(path: string): string | undefined {
  const match = path.match(/^\/api\/profile-select\/([^/]+)$/);
  return match?.[1] === undefined ? undefined : decodeURIComponent(match[1]);
}

/**
 * The unreachable text, which depends on the host name in the URL.
 *
 * A `.local` name is resolved by mDNS. The runner image is distroless and has
 * no mDNS resolver, so inside Docker such a name usually does not resolve at
 * all. `.env.example` ships `http://gaggiuino.local`, so this is a likely
 * first-run failure, and "the machine may be powered off" sends the user to
 * check the one thing that is not wrong. The hint is added for every `.local`
 * failure, not only a detected lookup failure: a runtime that reports the
 * lookup like a refused connection still gets it.
 *
 * A URL with an IP address gets the plain text, unchanged.
 *
 * Exported for the write tools. Their own text for an unreachable machine
 * says the write may have landed, which is false when the name did not
 * resolve: then no request left this server.
 */
export function describeUnreachable(
  error: UpstreamUnreachableError,
  machineUrl: string,
): string {
  const host = URL.parse(machineUrl)?.hostname ?? machineUrl;
  const mdns = /\.local\.?$/i.test(host);
  if (error.nameNotResolved) {
    const advice = mdns
      ? "A .local name relies on mDNS. It does not resolve while the machine is switched off, and it usually does not resolve inside this server's Docker container at all. Ask the user to check that the machine is on. If it is, ask them to set GAGGIUINO_URL to the machine's IP address and restart the server."
      : "Ask the user to check the host name in GAGGIUINO_URL, or to set it to the machine's IP address and restart the server.";
    return `Could not reach the Gaggiuino machine at ${machineUrl}: the name ${host} did not resolve to an address, so no request was sent. ${advice}`;
  }
  const text = `Could not reach the Gaggiuino machine at ${machineUrl}. The machine may be powered off, asleep, or unreachable on the network. Ask the user to check that it is turned on and connected.`;
  return mdns
    ? `${text} If it is on: a .local name relies on mDNS, which usually does not resolve inside this server's Docker container. Ask the user to set GAGGIUINO_URL to the machine's IP address and restart the server.`
    : text;
}

/**
 * The `tool.call` fields that say why the machine could not be reached, or
 * `undefined` for any other error.
 *
 * `describeUpstreamError` leaves the network error out of the model's text.
 * The operator still needs it: without it a timeout, a refused connection and
 * a name that did not resolve wrote the same record. The dispatcher adds these
 * fields when the error reaches it. A tool that catches the error and answers
 * anyway, from the bundled documentation or with advice of its own, passes
 * them on in its reply. So the record is the same on both paths.
 */
export function unreachableLogFields(
  error: unknown,
): Record<string, unknown> | undefined {
  return error instanceof UpstreamUnreachableError
    ? { attempts: error.attempts, upstreamReason: error.reason }
    : undefined;
}

/**
 * The `tool.call` fields for a tool that answers anyway after any upstream
 * failure, or `undefined` for an error that is not one.
 *
 * `list_profiles` and `get_profile_info` answer from the bundled
 * documentation when the machine's answer cannot be used, and their record
 * says `ok`. An `ok` record has no `reason`. So the cause goes in
 * `upstreamReason`: the network error for an unreachable machine, as
 * `unreachableLogFields` gives it, and the error's own message for an HTTP
 * error or a body this server could not read. Without it, a router page on
 * the machine's address left no trace in the log.
 */
export function fallbackLogFields(
  error: unknown,
): Record<string, unknown> | undefined {
  if (error instanceof UpstreamHttpError) {
    return { upstreamReason: `${error.message} for ${error.path}` };
  }
  if (error instanceof MalformedUpstreamError) {
    return { upstreamReason: error.message };
  }
  return unreachableLogFields(error);
}

/**
 * Render an upstream failure as text a model can act on, or return `null` when
 * the error is not one of ours (in which case the caller should not pretend to
 * understand it).
 *
 * A `ReadAbortedError` gets `null` on purpose. It says nothing about the
 * machine, so a tool must not turn it into an answer about the machine. It
 * throws it on, and the dispatcher answers it.
 *
 * An `UnusableIdError` gets text. It is not about the machine either, but it
 * has an answer: the id cannot be sent, and nothing was.
 */
export function describeUpstreamError(
  error: unknown,
  machineUrl: string,
): string | null {
  if (error instanceof UpstreamUnreachableError) {
    return describeUnreachable(error, machineUrl);
  }

  if (error instanceof UpstreamHttpError) {
    const shotId = shotIdFromPath(error.path);
    if (error.status === 404 && shotId !== undefined) {
      return `No shot with id '${shotId}' exists on the machine. Gaggiuino keeps only a limited shot history, so older ids expire. Call get_latest_shot_id to get the id of the most recent shot, then retry.`;
    }
    const selectedProfileId = profileIdFromPath(error.path);
    if (error.status === 404 && selectedProfileId !== undefined) {
      return `The machine has no profile with id '${selectedProfileId}', so nothing was changed. Call list_profiles to see the ids it actually holds — the id select_profile needs is the machineProfileId field, not the documentation id.`;
    }
    if (error.status === 404) {
      return `The Gaggiuino machine has no endpoint at ${error.path} (HTTP 404). This usually means the machine is running a firmware version that does not expose it.`;
    }
    if (error.status === 501) {
      // A definitive answer, so the client does not retry it, and the text
      // must not tell the caller to. The status alone says nothing the user
      // can act on, so the machine's own words go with it.
      const machineSaid = error.detail ? ` It said: ${error.detail}` : "";
      return `The Gaggiuino machine does not support ${error.path} (HTTP 501), so it did nothing.${machineSaid} Retrying will not help.`;
    }
    return `The Gaggiuino machine returned HTTP ${error.status} (${error.statusText}) for ${error.path}. This is a fault on the machine side, not a bad request. Ask the user to check the machine, then retry.`;
  }

  if (error instanceof MalformedUpstreamError) {
    if (error.foreign) {
      return `Something at ${machineUrl} answered ${error.path}, but not with JSON: ${error.detail}. The Gaggiuino answers in JSON, so this is probably a different device or web page on that address, such as a router page, a captive portal, or another device that now has the machine's IP address. Ask the user to check that GAGGIUINO_URL is the Gaggiuino's own address. If it is, the machine may be mid-reboot, and retrying may help.`;
    }
    return `The Gaggiuino machine returned a response for ${error.path} that this server could not understand: ${error.detail}. The machine may be mid-reboot, or running firmware this server does not support. Retrying may help; if it does not, this is a bug worth reporting.`;
  }

  if (error instanceof UnusableIdError) {
    const advice =
      error.kind === "shot"
        ? "Call get_latest_shot_id for the id of the most recent shot, or list_recent_shots for older ones."
        : "The machine's own profile list gave this id, so this server cannot act on that profile. The user can make the change on the machine itself.";
    return `'${error.id}' cannot be a ${error.kind} id. In a request to the machine it would name a different endpoint, or no endpoint, so no request was sent and nothing changed on the machine. ${advice}`;
  }

  return null;
}
