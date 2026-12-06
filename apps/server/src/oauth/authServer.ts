import { OAuthMetadataSchema } from "@modelcontextprotocol/core";
import { type AuthServerConfig } from "./metadata";
import { ALL_SCOPES } from "./scopes";

/**
 * RFC 8414 authorization-server metadata for the built-in authorization server.
 *
 * The issuer is a bare origin, which is why this exact path is correct:
 * RFC 8414's path-insertion rule ("insert `/.well-known/...` before the issuer's
 * path component") collapses when there is no path component. `config.ts`
 * rejects a `MCP_PUBLIC_URL` with a path for precisely this reason.
 */

export const AUTHORIZATION_SERVER_PATH =
  "/.well-known/oauth-authorization-server";

export const AUTHORIZE_PATH = "/oauth/authorize";
export const TOKEN_PATH = "/oauth/token";

/**
 * The largest form body `/oauth/authorize` and `/oauth/token` will read.
 *
 * Both routes are public: they run ahead of the `/mcp` gate, before any
 * credential is checked. Each used to read its whole body with `req.text()`,
 * so the only bound was Bun's 128 MiB default (#253). A real body is under
 * 1 KiB: measured, a consent POST is about 650 bytes and a refresh about 600.
 * The cap leaves room above that, because the consent form carries a signed
 * copy of the authorization request, and that includes the client's own
 * `state`. `MAX_CONSENT_TOKEN_CHARS` keeps that copy inside the cap.
 */
export const MAX_FORM_BYTES = 16 * 1024;

/**
 * The longest `request_token` a consent page may carry.
 *
 * The token is a signed copy of the authorization request, so its length
 * follows the client's `state`, `resource` and the rest. The consent POST sends
 * it back in a form held to `MAX_FORM_BYTES`. So `GET /oauth/authorize`
 * refuses a request whose token would be longer than this, and half the form
 * stays free for the passphrase. Before this bound, a client with a 12 KiB
 * `state` got a consent page whose every submission was a 413.
 *
 * The token is base64url, which a form leaves as it is, so its characters are
 * its bytes in the body.
 */
export const MAX_CONSENT_TOKEN_CHARS = MAX_FORM_BYTES / 2;

/**
 * Requesting a refresh token is what `offline_access` buys, and Claude appends
 * it only when the metadata lists it. Without a refresh token the owner
 * re-consents constantly on iOS.
 */
export const SCOPE_OFFLINE_ACCESS = "offline_access";

/**
 * Only ever called for the built-in authorization server, where `issuer` and
 * `publicOrigin` are the same value. The endpoints are still built from
 * `publicOrigin`, because that is the field that means "a path on this server" —
 * with an external issuer this document is not served at all, and reading
 * `issuer` here would be correct only by coincidence.
 */
export function authorizationServerMetadata(
  config: AuthServerConfig,
): Record<string, unknown> {
  return OAuthMetadataSchema.parse({
    authorization_endpoint: `${config.publicOrigin}${AUTHORIZE_PATH}`,
    // Both of these are what makes Claude choose CIMD over hunting for a
    // `registration_endpoint`. It requires *both*: the flag alone, or `"none"`
    // alone, sends it looking for an endpoint this server deliberately does not
    // have. A test asserts the pair.
    client_id_metadata_document_supported: true,
    // Mandatory. Claude sends `code_challenge_method=S256` on every
    // authorization request regardless of how the client was registered, and
    // the spec says a client MUST refuse to proceed if this is absent.
    code_challenge_methods_supported: ["S256"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    issuer: config.issuer,
    response_types_supported: ["code"],
    scopes_supported: [...ALL_SCOPES, SCOPE_OFFLINE_ACCESS],
    token_endpoint: `${config.publicOrigin}${TOKEN_PATH}`,
    token_endpoint_auth_methods_supported: ["none"],
  });
}
