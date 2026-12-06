# Gaggiuino MCP Server

A Remote [MCP](https://modelcontextprotocol.io) server for integrating a [Gaggiuino](https://gaggiuino.github.io/) espresso machine with AI tools. Ask your AI assistant to check machine status, analyze shot data, and get dial-in guidance.

## Features

### MCP Tools

**Shot Analysis**
- `get_status` - Current machine status (temperature, pressure, weight, water level)
- `get_latest_shot_id` - Most recent shot, id and headline numbers in one call
- `list_recent_shots` - The last few shots summarised, for trends over a session
- `get_shot_data` - Structured shot summary with metrics
- `get_shot_raw_data` - Complete time-series data
- `view_shot_graph` - Interactive shot graph, shown in hosts that support MCP Apps (other hosts get the text summary only) (pressure, flow, weight over time with target overlays and optional shot comparison)

**Profiles and Settings**
- `list_profiles` - Profiles on the machine, merged with this server's documentation
- `get_profile_info` - Everything known about one profile
- `get_machine_settings` - Boiler, steam, and scale configuration as the machine reports it
- `get_maintenance_status` - Descale and backflush history the machine tracks itself, with shots since each
- `get_dial_in_guidance` - Expert guidance for analyzing espresso shots
- `select_profile` - Switch the active profile (changes the machine; requires an authenticated server). If two profiles on the machine share a name, a host with elicitation forms asks you which one you mean; `get_profile_info` and `delete_profile` do the same
- `upload_profile` - Save a new brew profile to the machine (changes the machine; requires an authenticated server). Creates only — it never updates, and the machine assigns a fresh id every time, so uploading twice leaves two profiles
- `delete_profile` - Delete a profile from the machine (destructive and irreversible; requires an authenticated server). It demands the profile's exact name back as confirmation, refuses to delete the currently selected profile, and always prompts for approval in the host — even under a stored "always allow". On a host that supports MCP elicitation forms, it then asks *you* to type the profile's name before anything is deleted; declining or dismissing the form deletes nothing

**MCP Prompts** - workflow templates your host surfaces as slash commands or menu items:

- `dial_in_new_bag` - first shots on a coffee you have not pulled before (bean, and optionally roast level, dose, and what you want in the cup)
- `diagnose_last_shot` - read the shot you just pulled against how it tasted (what was wrong, and optionally what you changed)
- `choose_profile` - pick a profile the machine actually holds for a coffee (roast level, and optionally drink and notes)
- `espresso_shot_analyst` - the dial-in guidance as a system prompt (same content as `get_dial_in_guidance`)

Each workflow prompt lays out the tools to call in order, so the analysis starts from the machine's own data rather than a guess.

**MCP Resources** - `gaggiuino://profiles` and `gaggiuino://profiles/{id}` for profile data

**MCP Skill** (beta) - `espresso-dial-in`, the dial-in guidance published through the [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview) extension. It is the same text as `get_dial_in_guidance`, but a host that supports MCP skills loads it only when the task needs it, and reads its reference sections (profile editing, profile documentation, diagnostics) one at a time. Claude Code lists it as `/<server>:espresso-dial-in` in local sessions. The guidance carries your equipment notes and lists the documented profiles, so an edit to `prompts.local.yaml` or `profiles.local.yaml` can change it. When it does, the host asks you to approve the skill again.

## Quick Start

The server is published as a multi-arch image (linux/amd64, linux/arm64) at
[`ghcr.io/ljcl/gaggiuino-mcp`](https://github.com/ljcl/gaggiuino-mcp/pkgs/container/gaggiuino-mcp),
so there is nothing to clone or build. It is also listed in the
[MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.ljcl/gaggiuino-mcp)
as `io.github.ljcl/gaggiuino-mcp`.

### 1. Download and Configure

```bash
mkdir gaggiuino-mcp && cd gaggiuino-mcp

curl -O https://raw.githubusercontent.com/ljcl/gaggiuino-mcp/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/ljcl/gaggiuino-mcp/main/.env.example
```

Edit `.env` with your Gaggiuino machine's address:

```bash
# Use the IP directly (recommended)
GAGGIUINO_URL=http://192.168.1.100

# Or if mDNS works on your network
GAGGIUINO_URL=http://gaggiuino.local
```

### 2. Start the Server

```bash
docker compose up -d
```

### 3. Verify

```bash
curl http://localhost:8000/health
```

The server is available at `http://<your-docker-host>:8000/mcp`.

### Choosing a Version

The compose file tracks `latest`, which is always the newest release, major releases included.
To pin a release line instead, set `GAGGIUINO_MCP_TAG` in the `.env` next to
`docker-compose.yml`. Compose reads this variable from that file (or your shell), never from
`apps/server/.env`.

```bash
GAGGIUINO_MCP_TAG=6.0    # newest 6.0.x patch
GAGGIUINO_MCP_TAG=6.0.0  # exact release
```

A pin holds back fixes as well as breaking changes. Only the newest release gets fixes, security
fixes included ([SECURITY.md](SECURITY.md#supported-versions)). A `6.0` pin gets 6.0.x patches
only until 6.1.0 ships, and an exact pin gets none. So move the pin forward on each release,
after you read the [CHANGELOG](CHANGELOG.md).

Builds of unreleased `main` are published as `edge` (and `main-<sha>`). They can carry a
breaking change that no release has announced yet, so use them only to try a fix before it ships.

### Upgrading

```bash
docker compose pull && docker compose up -d
```

On `latest`, this command takes you to a new major release as soon as one ships. Read the
[CHANGELOG](CHANGELOG.md) before you do. A major release can stop a client you use from
connecting, and it can make your host ask you again to approve a tool.

**From 4.x: 5.0 and later serve only the 2026-07-28 MCP revision.** A client that still speaks a
2025 revision cannot connect. The server answers it with HTTP 400 and JSON-RPC error `-32022`,
and the error's `data.supported` lists `2026-07-28`. With OAuth on, the client can still sign
in, and the refusal comes on its first request after that. Such a client starts with an
`initialize` request, and the server logs it as `mcp.legacy_refused`, with its `client`,
`clientVersion`, `protocolVersion` and `userAgent`:

```bash
docker compose logs --no-log-prefix 2>&1 | jq -cR 'fromjson? | select(.event == "mcp.legacy_refused")'
```

Update that client. claude.ai, Claude Desktop and the mobile apps speak 2026-07-28. Claude Code
speaks it only from a recent version, and not while `MCP_SDK_GENERATION=v1` or
`MCP_PROTOCOL_NEGOTIATION=legacy` is set, whatever its version. [Claude Code](#claude-code) has
the details. If you cannot update the client, set `GAGGIUINO_MCP_TAG=4.0`. The 4.0 line is the
last one that serves both revisions. Like every older line, it gets no fixes, security fixes
included, so use it only until the client catches up. From 6.x, the move to 4.0 and the move
back each change what the server advertises for `upload_profile`, so each time the host asks
you to approve that tool again.

**A major release can ask you to approve a tool again.** A host stores an "always allow" choice
for a tool against what this server advertises for it: its title, description, annotations,
`_meta` and schemas. When a release changes any of those for a tool, the host asks you about
that tool again. A required check on every pull request makes such a change declare itself
breaking, so it comes in a major release. To see which tools a release changes, compare its tag with the one before
it (for example
[v5.0.1...v6.0.0](https://github.com/ljcl/gaggiuino-mcp/compare/v5.0.1...v6.0.0)) and look at
`apps/server/src/tool-contract.json`. Each entry that changed is a tool the host asks about
again. 6.0.0 changed `upload_profile` and no other tool, and its CHANGELOG entry says so.

**The `espresso-dial-in` skill can ask again in any release.** Its approval is tied to the
digest of the dial-in guidance text. That text can change in a patch or minor release too, and
each change makes the host ask you to approve the skill again. An edit to `prompts.local.yaml`
or `profiles.local.yaml` can do the same, because the guidance carries your equipment notes and
lists the documented profiles.

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `GAGGIUINO_URL` | `http://gaggiuino.local` | URL of your Gaggiuino machine |
| `PORT` | `8000` | Port for the MCP server |
| `HOST` | `0.0.0.0` | Host to bind to |
| `MCP_PUBLIC_URL` | _(unset)_ | Public `https` origin clients reach this server on, with no path (e.g. `https://box.tailnet.ts.net`). Set together with `MCP_OAUTH_SECRET` to enable OAuth. The server advertises this origin plus `/mcp` as the OAuth `resource`. That is also the URL you enter in the client (e.g. `https://box.tailnet.ts.net/mcp`), so its origin must be this value exactly. |
| `MCP_OAUTH_SECRET` | _(unset)_ | Signing key for self-issued OAuth tokens, at least 32 characters (`openssl rand -hex 32`). Keep it stable across restarts so clients stay signed in. Setting only one of these two fails at startup. |
| `MCP_OAUTH_PASSPHRASE_HASH` | _(unset)_ | scrypt hash of the passphrase you type on the consent page when connecting a client. Required whenever the built-in authorization server is on — without it the consent page would grant a token to anyone who reached it, so the server refuses to start. Generate it with the published image, as [Securing the endpoint](#securing-the-endpoint) shows; never store the passphrase itself. |
| `MCP_OAUTH_ISSUER` | _(unset)_ | Delegate token issuing to an identity provider you already run (Authentik, Keycloak, Authelia, Zitadel, Kanidm, `tsidp`). Set it and this server serves no OAuth endpoints of its own, verifying RS256/ES256 tokens against the issuer's JWKS instead. Requires `MCP_PUBLIC_URL`; refuses to start alongside `MCP_OAUTH_SECRET` or `MCP_OAUTH_PASSPHRASE_HASH`. See [Using an external identity provider](#using-an-external-identity-provider). |
| `MCP_ALLOWED_ORIGINS` | _(empty)_ | Comma-separated browser origins allowed to call `/mcp`. `*` allows any (unsafe). |
| `MCP_ALLOWED_HOSTS` | _(empty)_ | Comma-separated `Host` header values to accept. Empty disables the check. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, or `silent`. Logs are one JSON object per line on stderr. |
| `GAGGIUINO_MCP_TAG` | `latest` | The image tag docker compose pulls. Compose reads it, not the server. See [Choosing a Version](#choosing-a-version). |

### Health and logs

`GET /health` returns JSON:

```json
{
  "status": "ok",
  "version": "3.2.0",
  "uptimeSec": 3412,
  "machine": {
    "url": "http://gaggiuino.local",
    "state": "unreachable",
    "lastCheckedAt": "2026-07-27T21:11:15.274Z",
    "lastError": "Unable to connect. Is the computer able to access the url?",
    "versions": {
      "coreVersion": "a06f97fd",
      "frontVersion": "a06f97fd",
      "staticVersion": "a06f97fd"
    }
  }
}
```

It answers `200` whenever the process is alive, **including while the machine is
unreachable** — your espresso machine is off most of the day, and the container
healthcheck reads the status code. `machine.state` is `ok`, `unreachable`, or
`unknown`, observed from the requests the server already makes rather than from
a probe, so `/health` puts no extra load on the machine. `machine.versions` is
observed the same way — remembered the first time anything reads the machine's
settings (`get_machine_settings`), never fetched by `/health` itself — so `null`
there means "this server has not read the settings yet", not "the machine
reports no version". Only those three documented fields are published: `/health`
is unauthenticated, so anything a future firmware adds under `versions` stays
out of it until someone decides otherwise.

Logs are one JSON object per line, so you can pick out what you need:

```bash
docker compose logs -f --no-log-prefix 2>&1 | jq -cR 'fromjson? | select(.event == "tool.call" and .outcome != "ok")'
```

`--no-log-prefix` drops the service name compose puts before each line, and `fromjson?` skips
any line that is not JSON.

### Securing the endpoint

**Turn on OAuth before exposing this server beyond your LAN.** Every tunnel
option below puts `/mcp` on the public internet. Without authentication, anyone
who learns the URL can read the machine's status, shot history, profiles and
settings. The tools that change the machine stay disabled until OAuth is
configured. The server prints a warning at startup while nothing is configured.

Three variables, all required together:

```bash
# 1. The public origin clients will reach the server on — no path, https only.
#    The server advertises this origin plus /mcp as the OAuth `resource`, and
#    that is the URL you type into Claude:
#    https://your-machine.tail-scale.ts.net/mcp
MCP_PUBLIC_URL=https://your-machine.tail-scale.ts.net

# 2. The key your tokens are signed with. Keep it stable across restarts, or
#    every restart signs you out of your phone.
openssl rand -hex 32

# 3. The passphrase you will type on the consent page. Store the hash, never
#    the passphrase. This runs the hasher inside the published image, so it
#    needs no checkout: it prompts, then appends the whole line to .env.
docker run --rm -i ghcr.io/ljcl/gaggiuino-mcp run apps/server/scripts/hash-passphrase.ts >> .env
```

Use `-i` and never `-t` (or `-it`). With a terminal attached, the prompt and
the passphrase you type both go to stdout, so the passphrase itself lands in
`.env`. From a checkout instead, run `bun install` once, then
`cd apps/server && bun run hash-passphrase >> ../../.env`.

**Then recreate the container — a plain restart is not enough:**

```bash
docker compose up -d --force-recreate
```

Compose tracks the *list* of `env_file` paths, not their contents, so editing
`.env` and running `docker compose up -d` (or `restart`) can reuse the existing
container along with the environment it was created with. The new variables
never reach the process and the server comes up unauthenticated exactly as if
you had not set them — with no error, because from its point of view nothing is
configured. Check what actually arrived:

```bash
docker inspect gaggiuino-mcp --format '{{range .Config.Env}}{{println .}}{{end}}' | grep MCP_
```

Setting only some of them fails at startup and names the missing one. That is
deliberate: silently falling back to an open endpoint is how somebody exposes a
tunnel believing it is protected. **The corollary is worth knowing when
diagnosing:** a server that is *running* and unauthenticated has seen none of
the three — if you believe you set them, the container is stale, not the config
wrong.

#### Why OAuth and not a shared token

OAuth is the only credential this server accepts. It accepts no fixed
credential in a header, such as an API key or a bearer token that a client
sends on every request. Claude's "Add custom connector" dialog has a **Request
headers** field for such a credential, but this server does not read it, so
leave that field empty (see [Connecting a client](#connecting-a-client)).
Support for a fixed bearer token is tracked in
[#278](https://github.com/ljcl/gaggiuino-mcp/issues/278).

The server dropped its shared secret in 2.0.0. At that time the dialog on a
personal plan offered an OAuth client ID and secret and no request-header
field, so no Claude connector could send the secret. (If a long-lived `.env`
still carries `MCP_AUTH_TOKEN` from a pre-2.0 install, delete the line: nothing
reads it, and it does not gate `/mcp`.)

When you connect, Claude discovers the endpoint, sends you to a consent page
served by this server, and you type the passphrase. There is nothing to
register and no client secret to store.

#### What each part protects

`/health` and the `/.well-known/*` discovery documents are deliberately
unauthenticated — the container's healthcheck presents no credential, and a
document a client fetches *in order to* authenticate cannot itself require
authentication.

`select_profile`, `upload_profile` and `delete_profile` — the tools that change
the machine — need the `espresso:write` scope. A token without it gets a `403`
that prompts Claude to ask you for the extra permission rather than failing
silently. With
nothing configured at all they refuse to run and say so, which is why an open
server is a defensible default for a LAN and a machine-control tool on one is
not.

Requests carrying an `Origin` header are rejected unless the origin is listed in
`MCP_ALLOWED_ORIGINS`. This is what stops any web page you happen to visit from
POSTing to a server running on your own network — a token does not help there,
because the browser sends it for you. Requests with no `Origin` (Claude Desktop,
`curl`, anything that is not a browser) are unaffected, so the default empty list
is the right setting for almost everyone.

Listing an origin also makes `/mcp` answer that origin's CORS preflight and
echo `Access-Control-Allow-Origin` on every answer, the `401` and `403`
refusals included. It also sends `Access-Control-Expose-Headers:
WWW-Authenticate`, because a browser hides that header from the page otherwise,
and it is the challenge that tells a client where to sign in or which scope to
ask for. Allowing an origin the browser then blocks would be an allowlist that
allows nothing.

`scripts/test-auth.sh` probes a running server for all of the above — the
discovery chain, the shape of the `401`, cross-host redirects and origin
validation. **Run it from outside your LAN.** Every failure it catches is a
failure of the URL *as Claude reaches it*, and the one that bites most often —
`MCP_PUBLIC_URL` disagreeing with the URL you typed into Claude — is invisible
from localhost.

```bash
BASE_URL=https://your-machine.tail-scale.ts.net ./scripts/test-auth.sh
```

### Customization

The server ships with generic profiles and prompts. Two local override files are merged on top of the defaults at startup:

1. **`prompts.local.yaml`** - equipment-specific dial-in guidance (your grinder model, basket, and other equipment details).

2. **`profiles.local.yaml`** - your own profiles, or overrides/removals of the defaults (set a profile ID to `null` to remove it).

Start from the examples:

```bash
curl -O https://raw.githubusercontent.com/ljcl/gaggiuino-mcp/main/apps/server/src/data/prompts.example-local.yaml
curl -O https://raw.githubusercontent.com/ljcl/gaggiuino-mcp/main/apps/server/src/data/profiles.example-local.yaml
```

These hold personal equipment configuration, so they are deliberately never baked into the published image. To use them, uncomment the `volumes:` block in `docker-compose.yml`:

```yaml
volumes:
  - ./profiles.local.yaml:/app/apps/server/src/data/profiles.local.yaml:ro
  - ./prompts.local.yaml:/app/apps/server/src/data/prompts.local.yaml:ro
```

From a repo checkout, copy each `*.example-local.yaml` to `*.local.yaml` alongside it in `apps/server/src/data/` instead - they are gitignored and picked up automatically.

A missing override file is fine. An override file that is present but cannot be read (for example, a bind mount the container's user, UID 65534, has no read access to), is not valid YAML, or has the wrong shape stops the server at startup. The log line is `config.invalid`, and it names the file and the bad key. The server does not ignore a broken override and continue without it.

## Connecting to AI Tools

Claude connects to a remote MCP server from Anthropic's cloud, not from your device. That holds
for claude.ai, Claude Desktop, the mobile apps and Claude Code cloud sessions, so your server
needs a public HTTPS URL. Claude Code running on your computer is different: a server you add
with `claude mcp add` is reached from that computer. The tunnel and proxy options below give the
server a public URL. [Local Network Only](#local-network-only) covers the direct address, and
[Connecting a client](#connecting-a-client), at the end of this section, adds the URL to Claude.

> Every tunnel and proxy option below publishes `/mcp` to the internet. Turn on OAuth
> first — see [Securing the endpoint](#securing-the-endpoint) — and set
> `MCP_PUBLIC_URL` to the exact origin you are about to publish.

Whichever ingress you pick, three things decide whether it works:

- **One origin serves everything.** `/mcp`, `/.well-known/*` and `/oauth/*` all
  have to be reachable at `MCP_PUBLIC_URL`. That is what keeps this one
  container.
- **Use a stable hostname.** A quick-tunnel hostname that rotates on restart
  changes the advertised `resource`, and the connector breaks every time.
- **No cross-host redirects.** If the registered URL `301`/`302`/`307`/`308`s to
  a different host, the `Authorization` header is dropped on the way. This is
  the usual cause of "works in MCP Inspector or Claude Code but not claude.ai" —
  apex-to-`www` canonicalisation in front of the server is the common way to hit
  it. `scripts/test-auth.sh` checks for it.

Claude caches discovery documents globally by URL for about five minutes, so a
metadata change is not live immediately — and a broken deploy's metadata can be
served for a few minutes after you fix it.

### Tailscale Funnel (Recommended)

[Tailscale Funnel](https://tailscale.com/kb/1223/funnel) exposes your server to the internet via a secure HTTPS URL:

```bash
tailscale funnel --bg 8000
# URL: https://your-machine.tail-scale.ts.net/mcp

# then, in your .env
MCP_PUBLIC_URL=https://your-machine.tail-scale.ts.net
```

**Funnel, not Serve.** Claude reaches your connector from Anthropic's own
infrastructure, and it refuses a hostname before sending a byte if any resolved
address is not globally routable — explicitly including `100.64.0.0/10`, which
is the tailnet's own range. `tailscale serve` publishes exactly those addresses.
Funnel publishes public records pointing at Tailscale's relays instead.
Connectors are also IPv4-only, so a hostname publishing only `AAAA` records
cannot be reached. One check covers both:

```bash
dig +short your-machine.tail-scale.ts.net   # must return a routable IPv4 address
```

Two things people reach for here and should not:

- **Do not allowlist Anthropic's egress range (`160.79.104.0/21`) as an access
  control.** Funnel does not forward the client IP, and `/oauth/authorize` is
  reached by *your own browser*, not by Anthropic — so an IP allowlist breaks
  the login while protecting nothing.
- **Do not trust the `Tailscale-User-Login` header.** `tailscaled` does strip
  forged copies, but only on traffic it proxies. This project ships
  `network_mode: host` with `HOST=0.0.0.0`, so the listener is directly
  reachable and anything on the host can set that header itself. Believing it
  would be a write-scoped authentication bypass.

### Cloudflare Tunnel

Use [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) to create a persistent tunnel to your server. Use a **named** tunnel with a
hostname you own, not a quick tunnel — a `trycloudflare.com` hostname changes on
every restart, and `MCP_PUBLIC_URL` has to change with it.

### ngrok

```bash
ngrok http 8000
```

Same caveat: a free ngrok hostname rotates. Reserve a domain, or expect to
re-add the connector each time.

### Behind your own reverse proxy

Proxy all three paths — `/mcp`, `/.well-known/*` and `/oauth/*` — to the same
upstream, and set `MCP_PUBLIC_URL` to the public origin. The proxy must not
canonicalise across hosts (see the redirect note above), and it must pass the
`Authorization` header through untouched. Serve the public origin on port 443:
a Claude connector cannot reach any other port (see
[Connecting a client](#connecting-a-client)).

### Using an external identity provider

If you already run Authentik, Authelia, Keycloak, Zitadel, Kanidm or `tsidp`,
set `MCP_OAUTH_ISSUER` to its issuer URL and this server stops being an
authorization server at all:

```bash
MCP_PUBLIC_URL=https://gaggiuino.tail1234.ts.net
MCP_OAUTH_ISSUER=https://idp.example.com/realms/home
```

`/oauth/authorize`, `/oauth/token` and
`/.well-known/oauth-authorization-server` stop being served entirely, and
protected-resource metadata points Claude at your issuer instead. Nothing is
signed here any more, so `MCP_OAUTH_SECRET` and `MCP_OAUTH_PASSPHRASE_HASH`
have no purpose — setting either alongside `MCP_OAUTH_ISSUER` is **refused at
startup** rather than ignored, because ignoring it would leave you believing in
a consent page that is never rendered.

`MCP_PUBLIC_URL` is still required: it is what the token's audience is checked
against.

Five things have to be true on the identity provider, whatever the product:

1. **S256 PKCE** advertised in `code_challenge_methods_supported`.
2. **Discovery reachable from Anthropic's egress range**, `160.79.104.0/21`. A
   WAF in front of your identity provider breaks the flow even when this server
   is perfectly reachable.
3. **Token audience equal to `MCP_PUBLIC_URL` + `/mcp`.** Keycloak needs an
   Audience-mapper client scope for this — it has no RFC 8707 support for the
   current spec versions, so the property the spec insists on hardest is manual
   configuration there.
4. **Redirect URI `https://claude.ai/api/mcp/auth_callback`**, plus
   port-agnostic `http://localhost/callback` and `http://127.0.0.1/callback` if
   you use Claude Code.
5. **Discovery and JWKS served uncompressed** when the request asks for
   `accept-encoding: identity`. This server refuses a compressed document
   rather than inflate it. If a proxy in front of the identity provider
   compresses anyway, the log says `oauth.issuer_document_compressed`.

**Dynamic client registration is not required**, which is worth stating
plainly because it changes the compatibility story: Claude accepts a
pre-registered client ID pasted into the connector dialog, so Authelia,
Authentik, Zitadel and Kanidm — none of which do DCR — are all perfectly usable
with one manually created client.

Tokens must be signed **RS256 or ES256**. No other algorithm is verified, and
that is a deliberate limit rather than an omission: accepting `HS256` against a
key fetched from a JWKS is the classic algorithm-confusion attack, in which an
attacker signs a token with the issuer's *public* key.

Discovery follows RFC 8414 first and falls back to
`/.well-known/openid-configuration`, so issuers that publish only the OpenID
document work unchanged. `scripts/test-auth.sh` already probes that chain
against whatever `authorization_servers` points at, so it diagnoses an external
issuer as readily as the built-in one.

`tsidp` deserves a note on cost rather than a recommendation: it means a second
container, a persistent `/data` volume, a tailnet ACL grant for `allow_dcr`,
`TAILSCALE_USE_WIP_CODE=1`, and an upstream that describes itself as
experimental and pre-1.0. Reach for it if you are already deep in Tailscale;
otherwise the built-in authorization server is less moving parts.

### Local Network Only

A client that runs on your own network can use the direct address:

```
http://<docker-host-ip>:8000/mcp
```

Claude Code running on your computer can use it, for a server you add with `claude mcp add`.
claude.ai, Claude Desktop, the mobile apps and Claude Code cloud sessions cannot, because they
connect from Anthropic's cloud.

**This route works only with OAuth off, so it gives you the read tools only.** OAuth ties the
server to one URL: it advertises `MCP_PUBLIC_URL` plus `/mcp` as its `resource`. A client that
connects on a LAN address finds a `resource` that does not match the URL it used, so it cannot
complete the sign-in. With OAuth off, `/mcp` is open to anyone who can reach the port. Every
read tool answers, and `select_profile`, `upload_profile` and `delete_profile` refuse every
call.

### Connecting a client

This server speaks one MCP revision, 2026-07-28. claude.ai (on the web and in the mobile apps)
and Claude Desktop speak it. Claude Code speaks it from a recent version, with conditions; see
[Claude Code](#claude-code). A client that still speaks a 2025 revision cannot connect; see
[Upgrading](#upgrading).

The URL to enter is the public origin plus `/mcp`, for example
`https://your-machine.tail-scale.ts.net/mcp`. The bare origin is not the MCP endpoint, and a
client that uses it gets `404`. With OAuth on, the origin must be `MCP_PUBLIC_URL` exactly.

claude.ai, Claude Desktop and the mobile apps reach a server only on the standard HTTPS port,
443. They cannot connect to a URL with another port, such as
`https://example.com:8443/mcp`. So publish the server on port 443, and leave the port out of the
URL and out of `MCP_PUBLIC_URL`.

#### claude.ai, Claude Desktop and the mobile apps

1. In claude.ai or Claude Desktop, open **Customize** > **Connectors**, select **+ Add**, then
   **Add custom connector**. A Free plan allows one custom connector.

   On a Team or Enterprise plan, an owner adds it instead: open **Organization settings** >
   **Connectors**, select **Add**, then **Custom** > **Web**. On Enterprise, a custom role that
   includes **Manage access to Libraries** can add it too. Members then find it in
   **Customize** > **Connectors** and select **Connect**.
2. Enter a name and the URL, then select **Continue**. Check the detected authentication
   settings and continue.
3. Under **Authentication**, with OAuth on, choose **Sign in now** or **Sign in when needed**,
   not **No sign in**.
4. Under **OAuth client**, keep **Use Claude's published identity (Recommended)** for the
   built-in authorization server. Claude then identifies itself with its client metadata
   document, so the server needs no client ID or secret. Do not choose **Register
   automatically**: that registers a client through a registration endpoint, and the built-in
   server deliberately has none, so the sign-in fails.

   For an [external identity provider](#using-an-external-identity-provider), choose by what it
   supports. Keep the published identity if it accepts client metadata documents. Choose
   **Register automatically** if it does dynamic client registration and does not accept them.
   `tsidp` does dynamic client registration when its `allow_dcr` grant allows it.
   `scripts/test-auth.sh` reports which of the two your provider advertises. Choose **Use your
   own OAuth client** if it needs a client you register. Enter its client ID, and its secret if
   it issued one.
5. Leave **Request headers** empty and select **Add**. To sign in, Claude opens this server's
   consent page, where you type your passphrase.

The connector belongs to your account, so claude.ai, Claude Desktop and the mobile apps all use
the same entry. To use it in a chat, select **+** at the lower left of the chat, then
**Connectors**, and turn it on.

#### Claude Code

If you sign in to Claude Code with your claude.ai account, the connector you added on claude.ai
already appears in `/mcp`. Do not add it again. It connects from Anthropic's servers and uses
the sign-in you gave on claude.ai. If `/mcp` does not list it, run `/status` to see which sign-in
is active.

Otherwise, for example when Claude Code uses an API key, add the server from a terminal on your
computer:

```bash
claude mcp add --transport http gaggiuino https://your-machine.tail-scale.ts.net/mcp
```

Add `--scope user` to use it in every project. Then run `/mcp` in Claude Code, select
`gaggiuino`, and sign in in the browser window it opens. A server you add this way takes
precedence over a claude.ai connector with the same URL, and `/mcp` then lists the connector as
hidden. So keep only one of the two.

Claude Code speaks 2026-07-28 only on its v2 MCP runtime:

- The v2 runtime is the default from Claude Code v2.1.232.
- In a session that does not fetch feature flags, it is the default only from v2.1.274. That
  covers sessions on Amazon Bedrock, Claude Platform on AWS, Google Cloud's Agent Platform or
  Microsoft Foundry, sessions signed in through a Claude apps gateway, and sessions with
  telemetry or feature-flag fetching turned off, for example with `DISABLE_TELEMETRY`.
- `MCP_SDK_GENERATION=v1` or `MCP_PROTOCOL_NEGOTIATION=legacy` keeps Claude Code on a 2025
  revision, whatever its version, so this server refuses it. Unset both.
- Anthropic can also keep a given server on the earlier revision with a feature flag. While it
  does that for this server, this server refuses Claude Code.

The rules come from Anthropic's
[Claude Code MCP documentation](https://code.claude.com/docs/en/mcp#mcp-client-runtimes), under
"MCP client runtimes". Check it there, because the versions move.

In a cloud session (Claude Code on the web), use the claude.ai connector, as above. The session
reaches it through Anthropic's cloud and uses the sign-in you gave on claude.ai.

Claude Code on your computer can also use the LAN address, but only with OAuth off; see
[Local Network Only](#local-network-only).

## Architecture

```
AI Tool (Claude Desktop, etc.)
    |
    |  HTTPS
    v
+-----------------------------+
|  HTTPS Tunnel               |
|  (Tailscale / Cloudflare /  |
|   ngrok / reverse proxy)    |
+-----------------------------+
    |
    |  HTTP (localhost:8000)
    v
+-----------------------------+
|  Gaggiuino MCP Server       |
|  (Docker container)         |
|  Bun + Streamable HTTP      |
+-----------------------------+
    |
    |  HTTP (local network)
    v
+-----------------------------+
|  Gaggiuino                  |
+-----------------------------+
```

The `/mcp` endpoint serves **only the stateless 2026-07-28 MCP revision**, via
the official v2 MCP SDK: every request carries its protocol version and client
info in `_meta`, there is no `initialize` handshake and no session, and
`server/discover` is the optional capability probe. A client that still speaks
a 2025 revision (2025-03-26 through 2025-11-25) gets HTTP 400 with JSON-RPC
error `-32022`, whose `data.supported` names `2026-07-28`; see
[Upgrading](#upgrading). GET and DELETE answer 405.

Because every request is checked against its `Mcp-Method` and `Mcp-Name`
headers (a mismatch is HTTP 400, `-32020`), a reverse proxy or tunnel can log,
meter or block by tool name without parsing the JSON body — for example, block
`delete_profile` at the edge.

## Development

Before you open a pull request, read [CONTRIBUTING.md](CONTRIBUTING.md). It
lists the checks to run and the rules that catch people out.

```bash
git clone https://github.com/ljcl/gaggiuino-mcp.git
cd gaggiuino-mcp

bun install          # Install all dependencies

bun run build        # Build all packages (Turborepo)
bun run test         # Run all tests
bun run lint         # Lint all packages
bun run check        # lint + test + typecheck + build + knip + boundaries + size + script tests

# Server
cd apps/server
bun run dev          # Watch mode
bun run test         # Server tests only

# Shot graph UI (run from the repo root)
bun run storybook    # Storybook on port 6006

# Regenerate JSON schemas (after changing Zod schemas in loader.ts)
cd apps/server
bun run generate-schemas
```

The `main` branch Storybook is published to GitHub Pages at
[ljcl.github.io/gaggiuino-mcp](https://ljcl.github.io/gaggiuino-mcp/) — a static build for
browsing the shot-graph and UI components without running anything locally.

### Running without a machine

The espresso machine is switched off most of the day, and you may not be on its
network at all. `bun run fake-machine` serves recorded `/api/*` payloads so the
server has something to talk to:

```bash
bun run fake-machine                  # port 8080; --port N to change it

# in another shell
GAGGIUINO_URL=http://localhost:8080 bun run dev
```

That gives you a working server: `get_status`, `list_profiles`,
`get_profile_info`, `get_maintenance_status`, and two real ~190-sample shot
captures for `get_shot_data` and `view_shot_graph`. `/health` reports
`machine.state: "ok"` once a tool has made a request, and fills in
`machine.versions` after anything reads the settings.

The payloads are recorded rather than invented — the status response is a
verbatim capture off real hardware, the settings and profile definitions come
from the vendored reference, and the shots are real captures. A test drives the
**real client** over the same route table, so a payload the client would reject
fails CI rather than quietly teaching the fake a wire format the firmware does
not use.

**What it is not.** It does not replace hardware verification, and a few things
are out of reach by construction:

- **Writes are refused with a 501.** It holds no state, so acknowledging a
  `select_profile` would be contradicted by the very next `list_profiles`.
- It cannot reproduce anything genuinely firmware-shaped: the 503 an ESP32
  returns while writing a shot to flash, its one-request-at-a-time
  serialisation, the WebSocket-only profile update path, or the type
  inconsistencies of a firmware revision nobody has captured yet.
- Shot ids are offset into a `900000000+` range so a fixture shot can never be
  mistaken for one of yours.

It never ships: the executable is at repo-root `scripts/`, which is not part of
the Docker build context, and its payloads are excluded from the image along
with the rest of the test scaffolding.

### Docker

`docker-compose.yml` pulls the published image. To build and run the image from your
checkout instead, layer the build override on top of it:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml build
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d
docker compose logs -f
```

The override tags the result `ghcr.io/ljcl/gaggiuino-mcp:dev` so a local build is never
mistaken for a published release.

## Troubleshooting

### Can't connect to gaggiuino.local

mDNS (`.local` hostnames) may not work inside Docker containers. Use the IP address directly in `GAGGIUINO_URL`.

### AI tool can't reach the server

Ensure your server is publicly accessible via HTTPS. Tools like Claude Desktop route requests through their own servers, so Tailnet-only access (e.g. `tailscale serve`) won't work - you need a public tunnel (e.g. `tailscale funnel`).

Check that the URL you entered ends in `/mcp`. The bare origin is not the MCP endpoint, and a
client that uses it gets `404`.

### A client stops connecting after an upgrade

If the log has an `mcp.legacy_refused` record, the client speaks a 2025 MCP revision, and 5.0
and later refuse it. [Upgrading](#upgrading) shows how to find the record and what to do. If
the client is Claude Code, check its version and its MCP variables first; see
[Claude Code](#claude-code).

### Server starts but can't reach Gaggiuino

The container uses `network_mode: host` to share the host's network stack. If your Gaggiuino is on a different network segment, adjust your Docker networking configuration.

## License

[MIT](LICENSE) © Luke Clark
