# Kosha Web — Design Spec

**Date:** 2026-12-13
**Status:** Draft, awaiting user review
**Scope:** Team access to kosha without sharing database credentials: a Next.js
web app on devserver that owns the database, and a pi extension that talks to
it over Tailscale.

## Goal

Every team member can use kosha from pi and from a browser. Nobody but the
server holds the Postgres credentials. Done means: a machine with no `dsn` in
its settings can run `kosha_remember`, `kosha_recall` and `kosha_profile`, and
the database no longer accepts connections from the tailnet.

## Stack

- **Next.js 16** (App Router, React 19), **Tailwind CSS v4** (CSS config, no
  `tailwind.config.ts`)
- **ui-sdk** (`@ui-sdk/react` + `@ui-sdk/core`) for every interactive
  component: Button, Input, Textarea, Select, Dialog, Menu, Command, Tabs,
  Toast, Timeline, Field. Styled with Tailwind using the shadcn tokens.
- **shadcn/ui** only for look and layout: theme tokens (CSS variables), Card,
  Table, Badge, Separator, page shell. No interactive shadcn component is
  installed, so no component exists twice.
- **Better Auth** with plugins `bearer` and `deviceAuthorization`, Postgres
  adapter on the kosha database
- **3d-force-graph** for the graph page, ported from `viewer/`

## Repository layout

npm workspaces: the root package `@zosmaai/kosha` (unchanged `src/`, the
extension, scripts) and `web/`. `web/` imports kosha modules as
`@zosmaai/kosha/src/...` with `transpilePackages: ["@zosmaai/kosha"]`.

```
kosha/
  package.json            # adds "workspaces": ["web"]
  src/                    # unchanged core, plus config split below
  extensions/kosha.ts     # becomes an HTTP client
  extensions/client.ts    # API client + token store
  scripts/                # migrate, backfill
  web/
    app/
      page.tsx                    # sign-in
      graph/page.tsx
      memories/page.tsx           # search + add form
      profile/[entity]/page.tsx
      device/page.tsx             # approve a pi login code
      users/page.tsx              # list, add, remove people
      api/auth/[...all]/route.ts  # Better Auth
      api/remember/route.ts
      api/recall/route.ts
      api/profile/route.ts
      api/graph/route.ts
      api/users/route.ts          # GET list, POST add
      api/users/[id]/route.ts     # DELETE
    proxy.ts              # redirects requests without a session cookie to /
    lib/auth.ts           # Better Auth config
    lib/kosha.ts          # server-only deps: db, embedder, judge, config
    lib/session.ts        # requireUser(): session → { user, entity } or 401
    lib/users.ts          # createUser(): validation + insert
    scripts/add-user.ts   # first user only; calls createUser()
    components/
```

`viewer/` and the `npm run viewer` script are deleted. The graph-building
logic in `viewer/graph.js` moves to `web/` with its test.

## Configuration

`src/config.ts` changes: `self` is no longer required. `remember` throws
`"no entity"` when neither `input.entity` nor `cfg.self` is set. The server
always passes an entity, so it never needs `self`.

**Server** (devserver, environment file of the service, never committed):

```
KOSHA_DSN               # postgres on 127.0.0.1 after lockdown
KOSHA_ENDPOINT          # http://100.73.184.79:8001/v1
KOSHA_LLM_MODEL
KOSHA_EMBEDDING_MODEL
KOSHA_EMBEDDING_DIM
KOSHA_AGENT_NAMES       # company-wide list, moves from per-machine config
KOSHA_ALLOWED_DOMAINS   # e.g. zosma.ai; comma list; empty = any domain
BETTER_AUTH_SECRET
BETTER_AUTH_URL         # https://devserver.tail3ff43a.ts.net
GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET
```

**Client** (each team member's `~/.pi/agent/settings.json`):

```json
{ "kosha": { "url": "https://devserver.tail3ff43a.ts.net" } }
```

That is the whole client config. Model ids, DSN and agent names live only on
the server.

## Authentication

### Browser

- Google is the only provider, with `disableSignUp: true` (not
  `disableImplicitSignUp`, which a client can bypass).
- Google sign-in links to a pre-created user row because account linking is on
  by default and Google reports verified emails. Since better-auth 1.6.11 the
  local row must have `emailVerified = true`, or sign-in fails with
  `account_not_linked`.
- Email domains come from `KOSHA_ALLOWED_DOMAINS`, never hardcoded, so another
  company deploys with its own domain. When it is set: adding a user with an
  email outside it is rejected, a `databaseHooks.session.create.before` hook
  refuses sign-in for such an email (covers users added before the list
  changed), and with exactly one domain Google gets the `hd` hint.
- Every signed-in user has full access. No roles, no admin plugin.
- `proxy.ts` does the cheap cookie redirect; every page and API route still
  calls `requireUser()` for the real check.

### Users and entities

The Better Auth `user` table gets one extra field, `entity` (string, required,
`input: false`): the kosha entity name of that person, e.g. `arjun`.

People are managed on the **Users page** (`/users`): list, add, remove. Any
signed-in user can use it (everyone is admin). Adding takes email, name and
entity, and inserts a row with `id`, `name`, `email`, `emailVerified = true`,
`entity`, timestamps. Validation, shared by page and script, lives in one
function `createUser()`:

- email well formed, unique, and inside `KOSHA_ALLOWED_DOMAINS` when set
- entity matches `^[a-z0-9][a-z0-9-]*$`

Removing deletes the user row; sessions and accounts cascade, so their pi
token stops working at the next call. A user cannot remove themselves, so the
last user can never lock everyone out. Removing a user does not touch their
kosha memories or entity.

`npm run add-user -w web -- --email x@zosma.ai --name "X" --entity x` calls the same
`createUser()`. It exists only to add the first user, on devserver, before
anyone can sign in.

### pi extension: device login

Better Auth's `deviceAuthorization` plugin, client id `kosha-pi`.

1. The user runs `/kosha-login` in pi. The extension requests a device code
   and prints the user code and `<url>/device`, and opens the browser.
2. The user signs in with Google if needed and approves the code on
   `/device`.
3. The extension polls the token endpoint and stores the session token in
   `~/.pi/agent/kosha-auth.json`, file mode `0600`.
4. Every API call sends `Authorization: Bearer <token>` (the `bearer` plugin).

Sessions last 30 days and roll: any use after a day extends them
(`expiresIn: 30d`, `updateAge: 1d`). A token idle for 30 days expires.

When there is no token or the server answers 401, the tool returns the text
`kosha: not signed in — run /kosha-login`. It never throws, so recall never
fails a task.

## API contract

All routes need a session (cookie or bearer). JSON in, JSON out. Errors:
`400 { error }` for bad input, `401 { error }` without a session,
`500 { error }` otherwise.

**`POST /api/remember`**

```ts
// request
{
  category: "fact" | "lesson" | "howto";
  content: string;            // trimmed, 1..4000 chars
  entity?: string;            // default: the signed-in user's entity
  kind?: "human" | "agent";
  provenance: { session_id: string | null; machine: string; cwd: string; model: string | null };
}
// response: RememberResult from src/remember.ts
```

The server adds `by: <user entity>` to the stored provenance, so a memory
written for an agent still records which person's session wrote it.

**`GET /api/recall?q=&entity=&category=&limit=`** — `limit` 1..50, default 10.
Response `{ results: RecallHit[] }`.

**`GET /api/profile?entity=&category=`** — response: the `profile()` result.

**`GET /api/graph`** — response: today's `viewer/server.ts` shape
`{ entities, memories, generated_at }`.

**`GET /api/users`** — `{ users: { id, name, email, entity, createdAt }[] }`.

**`POST /api/users`** — body `{ email, name, entity }`; `createUser()`
validation; `201 { user }`, `400` on invalid input, `409` on duplicate email.

**`DELETE /api/users/:id`** — `204`; `400` when `id` is the caller.

The extension formats these responses into the same text it returns today.

## Pages

| Route | Content |
|-------|---------|
| `/` | Google sign-in; redirects to `/graph` when signed in |
| `/graph` | 3D graph of entities and memories |
| `/memories` | Search (Command palette), results table, form to add a memory |
| `/profile/[entity]` | Entries grouped by category; Timeline of superseded versions |
| `/device` | Enter or confirm a device code, approve or deny |
| `/users` | List people; add (email, name, entity); remove |

Memories added from the web carry provenance
`{ machine: "web", session_id: null, cwd: "", model: null }`.

## Deployment

- devserver, Node under a systemd user service `kosha-web`, running
  `next start -H 127.0.0.1 -p 3000`.
- `tailscale serve` publishes it as `https://devserver.tail3ff43a.ts.net`
  (port 443; if 443 is already served on devserver, 8443). Google needs https
  and a real domain for the redirect URI; `ts.net` qualifies. Binding to
  localhost makes "Tailscale only" true.
- Google redirect URI: `https://devserver.tail3ff43a.ts.net/api/auth/callback/google`.
- Auth tables are created once with `npx @better-auth/cli migrate`; kosha
  tables keep `npm run migrate`.

## Database lockdown

1. Confirm which container is live (`docs/setup.md` says `kosha-db` on 5435,
   dim 768; `CONTEXT.md` says `company-brain-db` on 5432, dim 4096) and fix
   whichever doc is wrong.
2. Dump the database.
3. Rebind the container's port to `127.0.0.1:5435` and rotate the password.
4. Remove the DSN and password from `docs/setup.md` and every spec.

`migrate`, `backfill` and `add-user` run on devserver only. Backfill from
another machine = copy its session JSONL to devserver, then run backfill there
with `--entity`.

## Phases

One spec, three phases, each shippable:

1. **Web + auth + API** — workspace, config split, Better Auth, pages, API
   routes, Users page, add-user, service and `tailscale serve`. The direct-DB extension
   keeps working meanwhile.
2. **Extension API mode** — HTTP client, `/kosha-login`, token store; the
   extension stops importing `src/db`.
3. **Lockdown** — the four steps above, only after phase 2 works on every
   team machine (until then 5435 stays open on the tailnet); docs (`setup.md`, `AGENTS.md`,
   `CONTEXT.md`) rewritten for the new setup.

## Testing

- Unit (vitest, no DB): config without `self`; `remember` without entity
  throws; API input validation; `requireUser` maps session to entity and
  rejects missing ones; `createUser()` rejects bad email, out-of-list domain
  and bad entity; delete-self is refused; extension client formats responses and maps 401 to
  the sign-in text; token file written with mode `0600`; graph builder (moved
  test).
- Manual on devserver: unknown Google account is rejected; pre-created user
  signs in; `/kosha-login` from a second machine with no `dsn`, then
  remember/recall/profile succeed; after lockdown, `psql` from the laptop to
  devserver:5435 is refused.

## Out of scope

Roles and per-entity visibility, self-signup, public internet access, mobile
layout, live updates, a hosted backfill API.
