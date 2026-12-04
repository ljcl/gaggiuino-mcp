import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  TEST_ISSUER,
  TEST_OAUTH_CONFIG,
  TEST_PASSPHRASE,
} from "./__fixtures__";
import { type AuthorizeDeps, handleAuthorize } from "./authorize";
import { createCodeStore } from "./codes";
import { type CheckVerdict } from "./passphraseQueue";
import { createRateLimiter } from "./rateLimit";

/**
 * `handleAuthorize` with a stubbed passphrase queue.
 *
 * `flow.test.ts` drives the real handler and the real queue. A full queue
 * there needs thirty-three real scrypt checks in flight, so the busy answer is
 * pinned here instead, with a queue that answers whatever the test says.
 */

const CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

function depsAnswering(verdict: CheckVerdict): AuthorizeDeps {
  return {
    codes: createCodeStore(),
    config: TEST_OAUTH_CONFIG,
    limiter: createRateLimiter({ maxAttempts: 1 }),
    passphrases: { check: () => Promise.resolve(verdict) },
    resolve: () =>
      Promise.resolve({
        clientId: CLIENT_ID,
        clientName: "Claude",
        redirectUris: [REDIRECT_URI],
      }),
  };
}

async function requestToken(deps: AuthorizeDeps): Promise<string> {
  const url = new URL(`${TEST_ISSUER}/oauth/authorize`);
  const challenge = createHash("sha256")
    .update(randomBytes(32).toString("base64url"))
    .digest("base64url");
  for (const [key, value] of Object.entries({
    client_id: CLIENT_ID,
    code_challenge: challenge,
    code_challenge_method: "S256",
    redirect_uri: REDIRECT_URI,
    response_type: "code",
  })) {
    url.searchParams.set(key, value);
  }
  const page = await handleAuthorize(new Request(url.toString()), deps);
  return (
    /name="request_token" value="([^"]+)"/.exec(await page.text())?.[1] ?? ""
  );
}

function consent(token: string, headers: Record<string, string> = {}) {
  return new Request(`${TEST_ISSUER}/oauth/authorize`, {
    body: new URLSearchParams({
      passphrase: TEST_PASSPHRASE,
      request_token: token,
    }).toString(),
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    method: "POST",
  });
}

describe("a full passphrase queue", () => {
  it("answers 503 with the form again, and issues no code", async () => {
    // The passphrase was never checked. The owner gets the same form back
    // with a fresh token, so submitting again is all it takes.
    const deps = depsAnswering("busy");
    const token = await requestToken(deps);
    const response = await handleAuthorize(consent(token), deps);
    expect(response.status).toBe(503);
    expect(response.headers.get("Location")).toBeNull();
    const html = await response.text();
    expect(html).toContain("busy");
    const retry = /name="request_token" value="([^"]+)"/.exec(html)?.[1];
    expect(retry).toBeTruthy();
    expect(retry).not.toBe(token);
  });

  it("counts nothing against a named caller", async () => {
    // Busy is not a wrong passphrase. With one attempt allowed, a single
    // counted failure would block this caller.
    const named = { "x-forwarded-for": "198.51.100.20" };
    const busy = depsAnswering("busy");
    await handleAuthorize(consent(await requestToken(busy), named), busy);
    expect(busy.limiter.isBlocked("198.51.100.20")).toBe(false);
  });
});
