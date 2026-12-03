import { readRequestText } from "../boundedBody";
import { logger } from "../logging";
import { MAX_CONSENT_TOKEN_CHARS, MAX_FORM_BYTES } from "./authServer";
import {
  type ClientMetadata,
  redirectUriAllowed,
  resolveClient,
} from "./clients";
import { type CodeStore, type PendingAuthorization } from "./codes";
import { isLoopbackOnly, renderConsentPage, renderErrorPage } from "./consent";
import { type AuthServerConfig } from "./metadata";
import { type PassphraseQueue } from "./passphraseQueue";
import { type RateLimiter } from "./rateLimit";
import { ALL_SCOPES, parseScopes } from "./scopes";
import { signConsentToken, verifyConsentToken } from "./tokens";

/**
 * `/oauth/authorize` — the only endpoint a human's browser touches.
 *
 * Two halves. `GET` validates the request and renders a consent page; `POST`
 * checks the passphrase and mints an authorization code. Everything a failure
 * can do depends on whether the `redirect_uri` has been established yet: before
 * that it can only be shown to the person, because redirecting to an unverified
 * URI is the open redirect the verification exists to prevent.
 */

export interface AuthorizeDeps {
  codes: CodeStore;
  config: AuthServerConfig;
  limiter: RateLimiter;
  passphrases: PassphraseQueue;
  /** Injected so tests can drive CIMD resolution without the network. */
  resolve?: (clientId: string) => Promise<ClientMetadata | undefined>;
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      // The consent page must never be framed: a clickjacked "Allow access"
      // is exactly the attack this page's passphrase is meant to stop.
      "X-Frame-Options": "DENY",
    },
    status,
  });
}

function redirectWithError(
  redirectUri: string,
  error: string,
  description: string,
  state?: string,
): Response {
  const target = new URL(redirectUri);
  target.searchParams.set("error", error);
  target.searchParams.set("error_description", description);
  if (state !== undefined) target.searchParams.set("state", state);
  // Deliberately no RFC 9207 `iss` parameter. A self-hosted server reported
  // that adding it correlated with Anthropic's backend ceasing to call /token
  // at all (anthropics/claude-ai-mcp#540). One user's observation rather than a
  // statement from Anthropic — and not worth testing on the owner's connector.
  return new Response(null, {
    headers: { "Cache-Control": "no-store", Location: target.toString() },
    status: 302,
  });
}

/**
 * The caller to count failed passphrases against, or `undefined` when nothing
 * tells one caller from another.
 *
 * Behind Tailscale Funnel there is no client address. The header is absent,
 * so every caller looks the same, the owner included. These attempts used to
 * share one bucket, keyed `"unknown"`. That let a stranger lock the owner out
 * (#252): ten wrong passphrases from anyone filled the bucket, and the owner's
 * correct passphrase then got a 429 without being checked. One request every
 * 90 seconds kept the lock in place.
 *
 * So this counter never counts or refuses an unidentified caller. The rule is
 * that a bucket a stranger can fill must never refuse the correct passphrase.
 * The passphrase queue is the one exception, and only while a flood lasts. Its
 * docblock says why.
 *
 * `undefined` is a different value from any header value, so a caller who
 * sends `x-forwarded-for: unknown` gets a bucket of its own and does not share
 * the owner's.
 *
 * The hard block stays for a caller that `x-forwarded-for` names. A stranger
 * fills that bucket only by sending the same value. Behind a proxy that
 * appends to the caller's own header, the first value is the caller's choice,
 * so a stranger who knows the owner's address could still do it. That needs
 * the address. The shared bucket needed nothing.
 *
 * Two costs follow, and they are stated here so they are decisions:
 *
 * - **CPU.** Each check costs the server ~36 ms of scrypt, and the caller
 *   nothing. For an unnamed caller this counter no longer refuses anything
 *   cheaply, so every attempt reaches scrypt. `PassphraseQueue` bounds that:
 *   checks run off the event loop, one at a time. A flood of wrong
 *   passphrases costs one core and slows the consent page. `/health` and
 *   `/mcp` keep answering. When `verifyPassphrase` used `scryptSync`, 200 such
 *   POSTs at once stalled `/health` for seven seconds.
 * - **Guessing.** Where the proxy strips the header or never sends it, as
 *   Funnel does, a caller cannot rotate it, but nothing counts its guesses
 *   either. The queue's pace is the only bound: one scrypt at a time, about
 *   25 guesses a second on a desktop CPU. Where the proxy appends, a caller
 *   rotates the first value and gets a fresh bucket on every request. So this
 *   counter never bounded a determined guesser there. It only slows one whose
 *   header stays the same, and the queue's pace bounds the rest. In every
 *   case, the length of the owner's passphrase is what stops guessing.
 */
function callerKey(req: Request): string | undefined {
  const forwarded = req.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || undefined;
}

async function validateRequest(
  params: URLSearchParams,
  deps: AuthorizeDeps,
): Promise<
  | { client: ClientMetadata; ok: true; request: PendingAuthorization }
  | { ok: false; response: Response }
> {
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";

  if (!clientId || !redirectUri) {
    return {
      ok: false,
      response: html(
        renderErrorPage(
          "Invalid authorization request",
          "The request is missing client_id or redirect_uri, so there is nowhere safe to send you back to.",
        ),
        400,
      ),
    };
  }

  const resolve = deps.resolve ?? resolveClient;
  const client = await resolve(clientId);
  if (!client) {
    return {
      ok: false,
      response: html(
        renderErrorPage(
          "Unknown client",
          `This server could not verify the application at ${clientId}. Its client metadata document was unreachable, malformed, or did not claim that address as its own client_id.`,
        ),
        400,
      ),
    };
  }

  if (!redirectUriAllowed(redirectUri, client)) {
    return {
      ok: false,
      response: html(
        renderErrorPage(
          "Redirect address not registered",
          `${redirectUri} is not one of the addresses this client declares, so this server will not send you there.`,
        ),
        400,
      ),
    };
  }

  // Past this point `redirect_uri` is trusted, so failures go back to the
  // client as RFC 6749 error redirects rather than to the person.
  const state = params.get("state") ?? undefined;

  if (params.get("response_type") !== "code") {
    return {
      ok: false,
      response: redirectWithError(
        redirectUri,
        "unsupported_response_type",
        "Only the authorization code flow is supported",
        state,
      ),
    };
  }

  const codeChallenge = params.get("code_challenge");
  if (!codeChallenge || params.get("code_challenge_method") !== "S256") {
    return {
      ok: false,
      response: redirectWithError(
        redirectUri,
        "invalid_request",
        "PKCE with code_challenge_method=S256 is required",
        state,
      ),
    };
  }

  // An unrecognised scope is dropped rather than refused: Claude appends
  // `offline_access` to obtain a refresh token, and refusing the whole request
  // over a scope this server does not model would break the flow it is for.
  // Refresh tokens are issued unconditionally, so nothing is lost by ignoring it.
  const requested = parseScopes(params.get("scope") ?? undefined);
  const scopes = requested.filter((scope) => ALL_SCOPES.includes(scope));

  return {
    client,
    ok: true,
    request: {
      clientId,
      clientName: client.clientName,
      codeChallenge,
      redirectUri,
      resource: params.get("resource") ?? undefined,
      scopes: scopes.length > 0 ? scopes : [...ALL_SCOPES],
      state,
    },
  };
}

async function handleGet(req: Request, deps: AuthorizeDeps): Promise<Response> {
  const validated = await validateRequest(new URL(req.url).searchParams, deps);
  if (!validated.ok) return validated.response;
  const { request } = validated;

  // Signed rather than parked in a map. This request arrives before any
  // credential has been checked, so anything it *stored* would be a store an
  // unauthenticated caller controls the contents of — see `signConsentToken`.
  const csrfToken = signConsentToken(request, deps.config.secret);
  if (csrfToken.length > MAX_CONSENT_TOKEN_CHARS) {
    // Refused here, where the client can be told, rather than on the POST,
    // where the owner would get a 413 for typing the right passphrase.
    logger.warn("oauth.authorize_too_large", {
      clientId: request.clientId,
      tokenChars: csrfToken.length,
    });
    return redirectWithError(
      request.redirectUri,
      "invalid_request",
      "The authorization request is too large. Send a shorter state or resource.",
      request.state,
    );
  }

  logger.info("oauth.authorize_prompt", {
    clientId: request.clientId,
    scopes: request.scopes,
  });

  return html(
    renderConsentPage({
      csrfToken,
      // The URI *this request* will use, not every URI the client declares.
      // A local process that publishes a document listing one hosted address
      // alongside a loopback one, and then asks for the loopback, is exactly
      // the case the warning is for — and passing the declared list means it
      // is the one case that never sees it.
      loopbackOnly: isLoopbackOnly([request.redirectUri]),
      request,
    }),
  );
}

/**
 * The consent form again, with an error above it.
 *
 * Re-signed rather than echoed back. The token the owner submitted is still
 * valid — it is stateless — but minting a fresh one is free, and it keeps the
 * retry page indistinguishable from a first render, so nothing downstream has
 * to reason about which kind of page it is looking at.
 */
function retryPage(
  pending: PendingAuthorization,
  deps: AuthorizeDeps,
  error: string,
  status: number,
): Response {
  return html(
    renderConsentPage({
      csrfToken: signConsentToken(pending, deps.config.secret),
      error,
      // Recomputed, not hardcoded false — the retry page is where the owner
      // types the passphrase most often, so the warning matters most here.
      loopbackOnly: isLoopbackOnly([pending.redirectUri]),
      request: pending,
    }),
    status,
  );
}

async function handlePost(
  req: Request,
  deps: AuthorizeDeps,
): Promise<Response> {
  // A cross-site POST cannot carry a valid `request_token`: it is HMAC-signed,
  // so another site cannot mint one, and same-origin policy stops it reading one
  // out of a rendered page. This is the cheap second lock: the consent form is
  // same-origin by construction, so any Origin that is not this server is a
  // forgery attempt regardless of what it carries. Scoped to this route —
  // `MCP_ALLOWED_ORIGINS` governs `/mcp` only and is untouched.
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== deps.config.issuer) {
    logger.warn("oauth.consent_bad_origin", { origin });
    return html(
      renderErrorPage(
        "Request refused",
        "This form was submitted from another site.",
      ),
      403,
    );
  }

  // Read as urlencoded text rather than `req.formData()`. The consent form is
  // two text fields, so multipart is never expected — and parsing it would
  // invite a `File` into a code path that only wants strings.
  let form: URLSearchParams;
  try {
    const read = await readRequestText(req, MAX_FORM_BYTES);
    if (!read.ok) {
      logger.warn("oauth.consent_too_large", { bytes: read.bytes });
      return html(
        renderErrorPage("Request refused", "The form was too large to read."),
        413,
      );
    }
    form = new URLSearchParams(read.text);
  } catch {
    return html(
      renderErrorPage("Request refused", "The form could not be read."),
      400,
    );
  }

  const requestToken = form.get("request_token") ?? "";
  const pending = verifyConsentToken(requestToken, deps.config.secret);
  if (!pending) {
    // Expired, forged, or signed by a secret this server no longer holds. All
    // one page, deliberately — see `verifyConsentToken`.
    return html(
      renderErrorPage(
        "This page has expired",
        "Start the connection again from the application you were signing in from.",
      ),
      400,
    );
  }

  const key = callerKey(req);
  if (key !== undefined) {
    if (deps.limiter.isBlocked(key)) {
      logger.warn("oauth.consent_rate_limited", { key });
      return html(
        renderErrorPage(
          "Too many attempts",
          "Too many incorrect passphrases. Wait a few minutes and start again.",
        ),
        429,
      );
    }
    // Counted now, in the same step as the test above, and taken back below
    // when it was not a failure. The check is async. Counted after it, every
    // concurrent request from this caller passed the test above before any
    // failure was recorded.
    deps.limiter.fail(key);
  }

  const passphrase = form.get("passphrase") ?? "";
  const verdict = await deps.passphrases.check(
    passphrase,
    deps.config.passphraseHash,
  );
  if (verdict === "busy") {
    // Not a failure: the passphrase was never checked, so the count goes back.
    // The page is the consent form again, so the owner only submits it again.
    if (key !== undefined) deps.limiter.refund(key);
    logger.warn("oauth.consent_busy", { clientId: pending.clientId, key });
    return retryPage(
      pending,
      deps,
      "This server is busy checking other attempts. Enter the passphrase again.",
      503,
    );
  }
  if (verdict === "mismatch") {
    logger.warn("oauth.consent_failed", { clientId: pending.clientId, key });
    return retryPage(pending, deps, "That passphrase was not correct.", 401);
  }

  if (key !== undefined) deps.limiter.reset(key);
  const code = deps.codes.issue(pending);
  logger.info("oauth.authorized", {
    clientId: pending.clientId,
    scopes: pending.scopes,
  });

  const target = new URL(pending.redirectUri);
  target.searchParams.set("code", code);
  if (pending.state !== undefined) {
    target.searchParams.set("state", pending.state);
  }
  return new Response(null, {
    headers: { "Cache-Control": "no-store", Location: target.toString() },
    status: 302,
  });
}

export async function handleAuthorize(
  req: Request,
  deps: AuthorizeDeps,
): Promise<Response> {
  if (req.method === "GET") return handleGet(req, deps);
  if (req.method === "POST") return handlePost(req, deps);
  return new Response("Method not allowed", {
    headers: { Allow: "GET, POST" },
    status: 405,
  });
}
