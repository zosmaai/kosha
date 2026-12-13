# Kosha MCP Server — Design Spec

**Date:** 2026-12-13
**Status:** Draft, awaiting approval
**Supersedes:** `2026-12-13-kosha-web-design.md` § *pi extension: device login*, and
the phase-2 bullet "Extension API mode" in that spec's Phases section.

## Goal

One authenticated surface for agents. Kosha stops being a library that holds a
database password and becomes an MCP server inside the dashboard. Every read
and every write carries a Better Auth access token. There is no unauthenticated
path and no client holds a DSN.

Done means: a machine with no `dsn` in its settings runs

```bash
pi mcp add kosha --url https://devserver.tail3ff43a.ts.net:8791/api/mcp
```

signs in once, and `remember`, `recall`, `profile` appear as `mcp__kosha__*`.
A request to `/api/mcp` without a valid token gets `401` and no data.

## Decision

| Option | Cost | Verdict |
|---|---|---|
| Bearer token + `/kosha-login` device flow in the pi extension | ~150 lines of client code, a token file to keep at `0600`, a polling loop, a refresh story | rejected |
| Thin extension shim proxying to an HTTP API | same client auth work as above, plus a proxy | rejected |
| **MCP server in the dashboard, pi as the OAuth client** | ~4 server files, 1 auth-config change, 8 generated tables, 0 client code | **chosen** |

Pi already implements the client half of MCP OAuth: discovery (RFC 9728 →
RFC 8414), dynamic client registration, PKCE with a loopback redirect, token
storage and refresh. Writing that by hand for kosha would be duplication.

Consequences, stated plainly:

- `/kosha-login`, `~/.pi/agent/kosha-auth.json` and the device-flow polling
  loop are **not built**. Pi owns authentication.
- The pi extension is **deleted** in this release. `/kosha-*` commands and
  `kosha_remember` and friends stop existing; the tools arrive as
  `mcp__kosha__remember`.
- The direct-DB path is closed. `KOSHA_DSN` reaches the database from devserver
  only, which is what makes phase 3 (database lockdown) possible.

The precedent is `~/code/zosmaai/finance/moneta`, a Next 16 + Better Auth app
that does exactly this. File-by-file it is: `src/app/api/mcp/route.ts`,
`src/app/.well-known/oauth-protected-resource/[...resource]/route.ts`,
`src/app/mcp-consent/page.tsx`, and three plugins in `src/lib/auth.ts`.

## Architecture

```
  pi (any machine)                    devserver, systemd kosha-web
  ────────────────                    ────────────────────────────
  mcp.json ──► /mcp login kosha ──►   /api/auth/*        Better Auth = OAuth 2.1 AS
                     │                 │ access token (JWT, aud = /api/mcp)
                     │                 ▼
                     └── Bearer ──►  /api/mcp           requireMcpAuth ─► tools
                                       │ entity from the token's claims
                                       ▼
                                     @kosha/remember, recall, profile ─► Postgres

  browser (people) ── cookie ──► /api/remember|recall|profile|graph ──► same functions
```

Two clients, one store. Agents arrive as MCP with a bearer token; the dashboard
keeps its cookie-authenticated routes because its client components already
fetch them (`memory-form.tsx`, `graph-canvas.tsx`).

## Server

### Packages (`web/`), pinned exactly

```
@better-auth/mcp            1.7.30    peer: better-auth ^1.7.30, matches our pin
@better-auth/oauth-provider 1.7.30    transitive, pin anyway; it is the AS
@modelcontextprotocol/server 2.5.0    createMcpHandler, McpServer, host/origin guards
zod                         4.x       required by the MCP SDK (^4.2)
```

`@better-auth/cimd` is **skipped**. Pi uses dynamic client registration when the
authorization server does not advertise Client ID Metadata Documents, and
`allowDynamicClientRegistration` is what the plugin needs. Add CIMD only if
sign-in reports a client it cannot register.

zod is not a coexistence problem after all: `better-auth@1.7.30` already depends
on `zod ^4.6.6`, and the MCP SDK wants `^4.2`. One zod, one type identity. (The
install risk noted during brainstorming came from moneta's older pin, not from
this version.)

### `web/src/lib/auth.ts`

Add two plugins beside the existing `bearer()` and `deviceAuthorization()`:

```ts
jwt(),
mcp({
  resource: process.env.MCP_RESOURCE_URL ?? `${process.env.BETTER_AUTH_URL}/api/mcp`,
  loginPage: "/sign-in",
  consentPage: "/mcp-consent",
  allowDynamicClientRegistration: true,
  allowUnauthenticatedClientRegistration: true,
  customAccessTokenClaims: ({ user }) => {
    // Fail closed for client-credentials tokens, which carry no user.
    if (!user) throw new Error("MCP access requires an authenticated user");
    return { entity: entityClaim(user), email: user.email };
  },
}),
```

The JWT plugin in front of it is required, not decoration: it publishes the JWKS
that `requireMcpAuth` verifies access tokens against.

`customAccessTokenClaims` is the whole identity story: the access token carries
`entity`, so a tool call is attributed without a database lookup. `sub` carries
the user id for anything that needs the person.

One new optional server env key, `MCP_RESOURCE_URL`, defaults to
`${BETTER_AUTH_URL}/api/mcp`. It exists so the audience can be pinned explicitly
if the public URL ever differs from the one Better Auth sees. It goes in
`~/.config/kosha-web.env` with the rest, and `web/README.deploy.md` gains the
`pi mcp add` line next to the service notes.

`deviceAuthorization()` stays until cleanup — it is one line, it is deployed,
and removing it is unrelated churn. Nothing new depends on it.

### Schema

`npx -y auth@1.7.30 generate --config ./src/lib/auth.ts --output /tmp/kosha-oauth.sql`
in `web/` with the service env loaded, reviewed as SQL, then applied with
`npx -y auth@1.7.30 migrate --config ./src/lib/auth.ts -y`. `auth@<better-auth
version>` is the CLI that already created the phase-1 tables; `@better-auth/cli@1.4.x`
is a different, older line and its migrations have not been run against 1.7.30
plugin schemas. Eight tables: `jwks`, `oauthClient`, `oauthResource`,
`oauthClientResource`, `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`,
`oauthClientAssertion`.

The existing `deviceCode` table proves the CLI writes Better Auth's camelCase
names into the `public` schema against this database, so the generated diff
should be additive only. Verified: `public.user` already has `entity` (NOT NULL,
unique), which is what the claim is built from. **The generated SQL is reviewed
before it runs against the database that holds real memories.**

### Routes

**`web/src/app/api/mcp/route.ts`** — the endpoint.

```ts
const handler = createMcpHandler(() => buildServer());   // new McpServer per call
const protectedHandler = requireMcpAuth(auth, (request, claims) => handler.fetch(request, { authInfo }), {
  resource: mcpResource,
});
export const POST = (request: Request) => {
  const rejected = hostHeaderValidationResponse(request, hosts) ?? originValidationResponse(request, origins);
  return rejected ?? protectedHandler(request);
};
```

`requireMcpAuth` verifies signature, issuer, audience and expiry before any tool
runs, and answers unauthenticated calls with a JSON-RPC `401` plus the RFC 9728
`WWW-Authenticate` header that starts pi's sign-in. Host and origin validation
are cheap and keep a Tailscale-only service from accepting foreign `Host`
headers.

**`web/src/app/.well-known/oauth-protected-resource/[...resource]/route.ts`** —
RFC 9728 discovery. 404 unless the catch-all is `api/mcp`, otherwise
`auth.handler(request)`. This is how pi learns which authorization server owns
the resource.

**`web/src/app/sign-in/page.tsx`** — the `loginPage`. The plugin redirects here
as `<loginPage>?<signed authorization params>`. The page renders the existing
`SignInButton` with
`callbackURL = "/api/auth/oauth2/authorize?" + window.location.search`, so after
Google sign-in the browser returns to the authorization request with a live
cookie and continues to consent. No new sign-in mechanics; `SignInButton`
already accepts `callbackURL`.

**`web/src/app/mcp-consent/page.tsx`** — a client page reading `client_id` and
`scope` from the query, posting `{ accept, scope, oauth_query }` to
`/api/auth/oauth2/consent`, then following the returned `url`. The endpoint is
Better Auth's; the page is ours.

### Tools — `web/src/lib/mcp-tools.ts`

| Tool | Input | Behaviour |
|---|---|---|
| `whoami` | — | `entity`, email, and the tool list. Proves auth end to end; the connection test. |
| `recall` | `query`, optional `entity`, `category`, `limit` | Search. Same formatting as today's extension. |
| `remember` | `category`, `content`, optional `entity`, `kind`, optional `provenance` | Writes through `src/remember.ts`. |
| `profile` | `entity`, optional `category` | Everything known about one entity. |

`McpServer({ name: "kosha", version, instructions })` carries the guidance the
extension used to put in `promptGuidelines`, because pi shows server
`instructions` in the `mcp_servers` system-prompt section:

> Store durable, reusable knowledge only: settled decisions, corrections to how
> something is done, mistakes not to repeat, procedures that were fixed. Never
> store routine progress, greetings or transient debugging. Recall before
> asking a person or repeating a past mistake.

Each tool's `description` repeats the one line that matters for it. Tool names
stay short; pi renders them as `mcp__kosha__<tool>`.

### Identity and attribution

- `claims.entity` is the caller. It is the default `entity` for `remember`, and
  always the `provenance.by` value.
- The `entity` argument means *who the memory is about*, which is a kosha
  feature: an agent records a colleague's preference under their name. The
  writer is still recorded in `by`. No tool takes the caller's identity from an
  argument.
- `provenance.machine`, `cwd`, `session_id`, `model` stay optional tool inputs,
  bounded at 500 characters as the HTTP route already validates. They are
  attribution metadata, not authority.

### Error handling

- Unauthenticated, expired or wrong-audience token: the middleware's `401`
  before any tool runs. Pi turns that into a sign-in prompt.
- A tool that fails returns `isError: true` with one line — `kosha remember:
  category must be one of fact, lesson, howto` — never a stack trace and never a
  DSN, SQL string or LLM endpoint. Anything not raised as `BadInput` or
  `ClaimsError` is logged and replaced by `internal error`, because only those
  two are known to be caller-facing text.
- `recall` never fails a task: the embedding endpoint failing degrades it to
  Postgres full-text search, and anything else (config, database) is caught and
  returned as `kosha: recall unavailable (<reason>)` for the model to read.

## Client

One command per machine, then one sign-in:

```bash
pi mcp add kosha --url https://devserver.tail3ff43a.ts.net:8791/api/mcp
```

```json
{ "mcpServers": { "kosha": { "url": "https://devserver.tail3ff43a.ts.net:8791/api/mcp",
  "description": "Company memory: durable facts, lessons and procedures from every agent and person." } } }
```

`/mcp login kosha` opens the browser. On a headless box such as devserver the
flow still completes: pi prints the authorization URL, the person approves it
on another machine and pastes the redirected URL back. Pi stores tokens in
`~/.pi/agent/mcp-auth.json` and refreshes them itself.

The client config key `kosha.url` in `~/.pi/agent/settings.json` is **not** used
by this path. The server URL lives in `mcp.json`, where the client that uses it
already reads from.

## What gets deleted

- `extensions/kosha.ts` — the whole file.
- `tests/extension.test.ts`.
- `package.json`: the `pi` field, and `extensions` from `files`.
- Client-side config in `docs/setup.md`: `dsn`, `endpoint`, models, `self`,
  `agentNames` for the pi client. Replaced by the `pi mcp add` line.
- Nothing in `src/`. It stays the server library the dashboard imports through
  `@kosha/*`. `scripts/migrate.ts` and `scripts/backfill.ts` stay: they are
  admin tools that run on devserver with a DSN by design, not an agent path.
- `src/config.ts` is unchanged. Its `self` field becomes unused on the server
  (MCP always supplies the entity) and is removed in the cleanup phase, not
  this one.

Publishing the npm package becomes optional once the extension is gone — the
web app imports `src/` through the workspace, not through the registry. Not
decided here.

## The bug this also fixes

`/api/remember` passes `entity: body.entity` straight through, and
`src/remember.ts` falls back to `cfg.self`, which the server does not set
(confirmed: no `KOSHA_SELF` in `~/.config/kosha-web.env`). So a call without
`entity` throws `no entity` and returns `500 internal error`. The dashboard's
own Remember form posts exactly that body (`memory-form.tsx`: `{ category,
content, provenance: { machine: "web" } }`) — **saving a memory from the web UI
is broken today**. Fix, one line: `entity: body.entity ?? user.entity`.

## Rollout order

The server must be live before the package loses the extension, or a machine
that upgrades first has no kosha at all.

1. Generate and review the schema SQL; apply it. Nothing reads the new tables yet.
2. Deploy `web/` with the MCP route, discovery route, sign-in and consent pages.
3. Verify from a laptop: `pi mcp add`, `/mcp login kosha`, `whoami` returns the
   right entity, `remember` writes, `recall` finds it, `profile` shows it.
4. Publish the package without the extension; each machine runs the
   `pi mcp add` line.
5. Confirm every team machine writes through MCP, then phase 3 lockdown: close
   port 5435 on the tailnet.

Step 2 needs a rebuild, not just a restart: `next start` does not re-read
`.env.local`, and the new plugins change the auth route set. Build with the env
loaded, then restart `kosha-web`.

Rollback before step 5 is redeploying the previous `web/` build; the extension
keeps working against the DSN until step 4.

## Testing

Unit (vitest, no database):

- `customAccessTokenClaims` mapping: a user with `entity` yields that claim; a
  user without one throws rather than issuing a token.
- Tool input validation: unknown category, empty content, over-length
  provenance, and `entity` never defaulting from the caller's argument.
- `remember` called with `claims.entity` writes under that entity and records
  `by` as the same value.
- `recall` tool: a thrown error becomes the `unavailable` text, not an `isError`
  protocol failure.
- `.well-known` route: `api/mcp` proxies to `auth.handler`; anything else 404s.

Manual on devserver:

- Unauthenticated `POST /api/mcp` returns `401` with `WWW-Authenticate`, no data.
- A deleted user's session stops refreshing; a token already issued keeps
  working until it expires (stateless JWT, `accessTokenExpiresIn` 3600s). One
  hour is the revocation latency this design has, and it is deliberate.
- `/mcp logout kosha` removes credentials, next call asks to sign in again.
- Recall still answers within its timeout when llama-swap on cachyos is down.

## Out of scope

- **A CLI.** "MCP or CLI" is read here as "whichever surface exposes the tools";
  MCP is that surface, and it is the only one with authentication. A `kosha`
  command later would be an MCP client with the same loopback OAuth — a second
  implementation of a flow pi already ships, so it is not built now. If you want
  a CLI in this phase, say so and it becomes its own design.
- Graph and entity-management tools over MCP. The graph stays a browser view.
- Multiple kosha instances, tenants or scopes. One store, one audience.
- Removing `deviceAuthorization()` and `bearer()`.
