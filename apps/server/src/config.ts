/**
 * Startup configuration, validated before the port is bound.
 *
 * Everything fails fast and names the wrong variable: unvalidated, a bad PORT
 * binds NaN and a malformed GAGGIUINO_URL surfaces much later as a failed
 * fetch inside a tool call, blamed on the machine being offline.
 */

export const DEFAULT_MACHINE_URL = "http://gaggiuino.local";
export const DEFAULT_PORT = 8000;
export const DEFAULT_HOST = "0.0.0.0";

export interface ServerConfig {
  host: string;
  machineUrl: string;
  port: number;
}

/** Thrown for a bad environment; `index.ts` prints the message and exits 1. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(
      `PORT must be an integer between 1 and 65535, got ${JSON.stringify(value)}`,
    );
  }
  return port;
}

function parseMachineUrl(value: string | undefined): string {
  if (value === undefined || value.trim() === "") return DEFAULT_MACHINE_URL;
  const raw = value.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(
      `GAGGIUINO_URL must be a valid URL, got ${JSON.stringify(raw)} (did you omit the http:// prefix?)`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(
      `GAGGIUINO_URL must be http or https, got ${JSON.stringify(url.protocol)}`,
    );
  }
  // The client appends paths to this, so a trailing slash would double up.
  return raw.replace(/\/$/, "");
}

/**
 * Validate `MCP_PUBLIC_URL` — the external identity this server answers as.
 *
 * The server has never needed to know its own public URL, and it cannot infer
 * one: Tailscale Funnel terminates TLS and hands the container plain HTTP on a
 * private address. It must not come from the `Host` header either, because the
 * value ends up as the `resource` an access token's audience is checked
 * against, and a caller controls `Host`.
 *
 * Returns the RFC 8707 canonical origin, which is what a client sends as
 * `resource`. `URL` does most of the canonicalisation itself — lowercasing the
 * scheme and host, dropping a default `:443`, dropping a trailing slash — so
 * those are normalised rather than rejected. What is rejected is anything that
 * would make the value ambiguous: a path (the issuer must stay a bare origin so
 * RFC 8414's path-insertion collapses), a query, a fragment, credentials, or a
 * scheme that is not https.
 *
 * Getting this wrong is silent in the worst way: discovery succeeds, a token is
 * issued, and then every single request 401s. `index.ts` logs the canonical
 * value at startup for exactly that reason.
 */
export function parsePublicUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const raw = value.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(
      `MCP_PUBLIC_URL must be a valid URL, got ${JSON.stringify(raw)} (did you omit the https:// prefix?)`,
    );
  }
  if (url.protocol !== "https:") {
    throw new ConfigError(
      `MCP_PUBLIC_URL must be https, got ${JSON.stringify(url.protocol)}. Claude reaches this server over the public internet, and OAuth credentials cannot cross plain HTTP.`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new ConfigError(
      "MCP_PUBLIC_URL must not contain credentials; it is published in discovery metadata",
    );
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new ConfigError(
      `MCP_PUBLIC_URL must be a bare origin with no path, query or fragment, got ${JSON.stringify(raw)} (try ${JSON.stringify(url.origin)})`,
    );
  }
  return url.origin;
}

/**
 * Validate `MCP_OAUTH_ISSUER` — an external authorization server to delegate to.
 *
 * Deliberately laxer than `parsePublicUrl` in one way and identical in the rest:
 * **a path is allowed**, because real self-hosted IdPs put the issuer under one
 * (`https://idp.example/realms/home` on Keycloak, `https://idp.example/application/o/gaggiuino/`
 * on Authentik). That is also why `discoveryUrls` has to implement RFC 8414's
 * path-insertion properly rather than appending a suffix — with a path the two
 * discovery URLs are genuinely different, not a suffix apart.
 *
 * https is required and not negotiable. This value decides which public keys are
 * trusted to authenticate every request; over plain HTTP anyone on the path
 * substitutes their own JWKS and mints themselves a token.
 *
 * There is deliberately **no private-address check** here, though `clients.ts`
 * refuses exactly those for `client_id`. The two differ in who supplies the
 * value: a `client_id` arrives from the caller, so fetching it is an SSRF sink,
 * whereas this comes from the operator's own environment and pointing it at
 * Authentik on the LAN or on a tailnet is the intended deployment.
 */
export function parseIssuerUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const raw = value.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(
      `MCP_OAUTH_ISSUER must be a valid URL, got ${JSON.stringify(raw)} (did you omit the https:// prefix?)`,
    );
  }
  if (url.protocol !== "https:") {
    throw new ConfigError(
      `MCP_OAUTH_ISSUER must be https, got ${JSON.stringify(url.protocol)}. It decides which signing keys are trusted to authenticate every request, and over plain HTTP anyone on the network path can substitute their own.`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new ConfigError(
      "MCP_OAUTH_ISSUER must not contain credentials; it is published in discovery metadata",
    );
  }
  if (url.search !== "" || url.hash !== "") {
    throw new ConfigError(
      `MCP_OAUTH_ISSUER must not have a query or fragment, got ${JSON.stringify(raw)}`,
    );
  }
  // An issuer identifier is compared byte-for-byte against the `iss` claim and
  // against the discovery document's own `issuer`, so the trailing slash has to
  // be settled here rather than at each comparison. Dropping it matches what
  // every IdP publishes.
  return url.pathname === "/"
    ? url.origin
    : `${url.origin}${url.pathname.replace(/\/$/, "")}`;
}

/**
 * The machine URL from `GAGGIUINO_URL`, validated.
 *
 * `loadServerConfig` calls this at startup, and `client.ts` calls it each time
 * it builds a client. One function for both means the client uses the same
 * value the startup log names.
 */
export function loadMachineUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  return parseMachineUrl(env.GAGGIUINO_URL);
}

/**
 * What each bind failure means, and what to change. Keyed by the error code.
 *
 * The advice can depend on the port. `EACCES` is the usual answer for a port
 * below 1024, but the operating system can refuse a higher one too: a raised
 * `ip_unprivileged_port_start`, or a security policy. The low-port advice is
 * given only where it is true.
 */
const LISTEN_FAILURES = new Map<
  string,
  { advice: (port: number) => string; reason: string }
>([
  [
    "EACCES",
    {
      advice: (port) =>
        port < 1024
          ? "A port below 1024 needs a privilege this server does not have. Set PORT to 1024 or above."
          : "The operating system refused this port to this server. Set PORT to another port, or check the host's port and security settings.",
      reason: "permission denied",
    },
  ],
  [
    "EADDRINUSE",
    {
      advice: () => "Stop that process, or set PORT to a free port.",
      reason: "another process already uses this port",
    },
  ],
  [
    "EADDRNOTAVAIL",
    {
      advice: () =>
        "Set HOST to one of this machine's addresses, or unset it to listen on every interface.",
      reason: "this machine has no such address",
    },
  ],
]);

/**
 * The log fields for a port the server could not bind, or `undefined` for any
 * other error.
 *
 * `Bun.serve` throws when it cannot bind. Uncaught, that prints a source excerpt
 * and a stack trace, which is not a record: an operator who filters the log on
 * `event` sees nothing. With `network_mode: host`, a clash with another service
 * on the host is a likely first-run failure, so `index.ts` logs these fields as
 * `server.listen_failed` and exits 1, the same way it handles `config.invalid`.
 *
 * Bun marks every bind failure the same way: `syscall: "listen"` and a string
 * `code`. `config.test.ts` checks that against the real `Bun.serve`. Any other
 * error is a bug, so this returns `undefined` and `index.ts` lets it throw with
 * its stack.
 *
 * The message names both variables with their values, because the fix is to
 * change one of them.
 */
export function describeListenFailure(
  error: unknown,
  { host, port }: Pick<ServerConfig, "host" | "port">,
): Record<string, unknown> | undefined {
  if (!(error instanceof Error)) return undefined;
  const { code, syscall } = error as { code?: unknown; syscall?: unknown };
  if (syscall !== "listen" || typeof code !== "string") return undefined;
  const known = LISTEN_FAILURES.get(code);
  const reason = known?.reason ?? error.message;
  const advice = known?.advice(port) ?? "Check PORT and HOST.";
  return {
    code,
    host,
    message: `Could not listen on HOST=${host} PORT=${port}: ${reason}. ${advice}`,
    port,
  };
}

export function loadServerConfig(
  env: Record<string, string | undefined> = process.env,
): ServerConfig {
  return {
    host: env.HOST?.trim() || DEFAULT_HOST,
    machineUrl: loadMachineUrl(env),
    port: parsePort(env.PORT),
  };
}
