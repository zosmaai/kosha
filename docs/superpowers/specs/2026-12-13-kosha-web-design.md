# Kosha Web — Design Spec

**Date:** 2026-12-13
**Status:** Draft, revised after review; awaiting user approval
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
- **ui-sdk** (`@ui-sdk/react` + `@ui-sdk/core`, pinned exactly to
  `0.1.0-beta.25`) for every interactive component: Button, Input, Textarea,
  Select, Dialog, Menu, Tabs, Toast, Field. Styled with Tailwind using the
  shadcn tokens.
- **shadcn/ui** only for look and layout: theme tokens (CSS variables), Card,
  Table, Badge, Separator, page shell. Its `ui-sdk` base style generates thin
  wrappers over `@ui-sdk/react`, so no component exists twice.
- **Better Auth** pinned exactly to `1.7.30` with plugins `bearer` and
  `deviceAuthorization`, Postgres adapter on the kosha database
- **3d-force-graph** `1.80.3` with its `three` peer for the graph page, ported
  from `viewer/`

## Repository layout

npm workspaces: the root package `@zosmaai/kosha` (core `src/`, the extension,
scripts) and `web/`.

`web/` is a stock Next.js app built by the generator, never hand-written:

```bash
npx create-next-app@latest web --ts --tailwind --eslint --app --src-dir \
  --import-alias "@/*" --use-npm --disable-git --no-agent-feedback \
  --no-agents-md --no-cache-components --no-react-compiler --yes
cd web && npx shadcn@latest init -d -y --base ui-sdk
npx shadcn@latest add card table badge separator -y
npm i -E @ui-sdk/react@0.1.0-beta.25 @ui-sdk/core@0.1.0-beta.25 \
  better-auth@1.7.30 3d-force-graph@1.80.3 three@0.187.0
npm i -D -E @types/three
```

`-y` is what makes both generators non-interactive. `--no-cache-components` is
required, not cosmetic: Cache Components is the App Router default, and with it
on a page that awaits `cookies()` outside `<Suspense>` fails `next build`, and
`export const dynamic = "force-dynamic"` is rejected as incompatible. That
would break the "every page calls `getUser()`" design below. `--no-react-compiler`
and `--no-agents-md` keep the output independent of saved generator preferences
and of `web/AGENTS.md` being rewritten on every `next dev`.

`--disable-git` keeps one repository. The generated `web/package-lock.json` is
removed when the workspace already exists (the generator writes none in that
case), because the root workspace owns the lockfile. `-E` saves exact versions:
plain `pkg@1.2.3` would save a caret range, and `shadcn init` itself writes
`^0.1.0-beta.25`.

After `init`, `web/src/app/globals.css` holds the shadcn tokens. The ui-sdk
layer stylesheet has to come first, above Tailwind, and `web.css` after it:

```css
@import "@ui-sdk/core/layer.css";
@import "tailwindcss";
@import "@ui-sdk/core/web.css" layer(components);
```

The generated `web/package.json` is renamed `@zosmaai/kosha-web`; `-w web`
still selects it by directory. Its `@types/node` is raised to `^24` to match the
root.

The generated layout puts the app in `web/src/`. `web/` imports core modules
through a tsconfig path alias `@kosha/*` → `../src/*`, next to the generated
`@/*` → `./src/*`. No `turbopack.root` is needed: with the lockfile at the
workspace root, Next picks that root up itself, and a relative `".."` only
earns a warning. For this to build, the relative `import`/`export` specifiers in
`src/`, `extensions/`, `scripts/` and `tests/` drop their `.js` suffix (62
today): Turbopack does not map `.js` to `.ts` (vercel/next.js#82945). The root
`tsconfig.json` already uses `moduleResolution: "bundler"`, and tsx, jiti and
vitest resolve imports without an extension. `web/` does not depend on
`@zosmaai/kosha` as a package, which would mean a symlink back to the repo.

The root `package.json` gets a `files` field (`src`, `extensions`, `scripts`,
`README.md`) so `web/` never ships in the pi package. That field only applies to
the published package, so the extension is installed from npm
(`npm:@zosmaai/kosha`); a `pi install git:…` still works but installs the web
dependencies too, because pi installs at the clone root and that root is a
workspace.

```
kosha/
  package.json            # adds "workspaces": ["web"] and "files"
  src/                    # core; changes listed under "Core changes"
  extensions/kosha.ts     # becomes an HTTP client
  extensions/client.ts    # API client + token store
  scripts/                # migrate, backfill
  web/
    next.config.ts              # as generated
    tsconfig.json               # @/* → ./src/*, @kosha/* → ../src/*
    vitest.config.mts           # resolve.tsconfigPaths, so @/ and @kosha/ resolve
    scripts/add-user.ts         # first user only; calls createUser()
    src/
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
      lib/auth.ts           # Better Auth config
      lib/kosha.ts          # server-only deps: db, embedder, judge, config
      lib/session.ts        # getUser(): session (cookie or bearer) → { user, entity } | null
      lib/users.ts          # createUser(): validation + insert; no `server-only` import (tsx runs it)
      lib/graph.ts          # ported from viewer/graph.js
      components/            # graph canvas is "use client" + dynamic import() of 3d-force-graph
```

There is no `proxy.ts`. A proxy would have to skip `/api/auth/*`, bearer calls
and static files, and it would still skip Server Functions. Instead, every page
calls `getUser()` and redirects to `/?callbackURL=<its own path and query>`
when there is no user. Every API route and Server Function calls `getUser()`
and returns `401` when there is no user. `/device?user_code=…` keeps its code
through sign-in this way.

`viewer/` and the `npm run viewer` script are deleted, along with `loadDsn`
(`src/config.ts`), its tests, and the `viewer/**` entry in `tsconfig.json`. The
graph-building logic in `viewer/graph.js` moves to `web/` with its test.

## Core changes

The few changes to `src/`:

- Relative imports lose their `.js` suffix (see above).
- `src/config.ts`: `self` is no longer required. `remember` throws
  `"no entity"` when neither `input.entity` nor `cfg.self` is set. The server
  always passes an entity, so it never needs `self`. `loadDsn` is removed.
- `src/remember.ts`: `Provenance` gets an optional `by: string`.
- The graph query (from `viewer/server.ts`) also selects `provenance->>'by'`.

## Configuration

**Server** (devserver, environment file of the service, never committed):

```
KOSHA_DSN               # postgres on 127.0.0.1 after lockdown
KOSHA_ENDPOINT          # http://100.73.184.79:8001/v1
KOSHA_LLM_MODEL
KOSHA_EMBEDDING_MODEL
KOSHA_EMBEDDING_DIM     # ≤ 2000 (src/migrate.ts rejects more)
KOSHA_AGENT_NAMES       # company-wide list, moves from per-machine config
KOSHA_ALLOWED_DOMAINS   # e.g. zosma.ai; comma list; empty = any domain
KOSHA_GLOBAL_SETTINGS=/dev/null   # ignore the service user's pi settings
BETTER_AUTH_SECRET
BETTER_AUTH_URL         # https://devserver.tail3ff43a.ts.net:8791
GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET
```

**Client** (each team member's `~/.pi/agent/settings.json`):

```json
{ "kosha": { "url": "https://devserver.tail3ff43a.ts.net:8791" } }
```

That is the whole client config. Model ids, DSN and agent names live only on
the server.

## Authentication

### Browser

- Google is the only provider, with `disableSignUp: true` (not
  `disableImplicitSignUp`, which a client can bypass). Unknown Google accounts
  are refused.
- Google sign-in links to a pre-created user only when the local row has
  `emailVerified = true` (checked in 1.7.30), so `createUser()` sets it.
- Email domains come from `KOSHA_ALLOWED_DOMAINS`, never hardcoded, so another
  company deploys with its own domain. When it is set, `createUser()` rejects
  an email outside it. With exactly one domain, Google's `hd` option is set;
  Better Auth enforces it, so only accounts of that Workspace domain can sign
  in. There is no sign-in hook: when the domain list shrinks, remove those
  people on `/users`, which deletes their sessions too.
- Better Auth's error redirect (`onAPIError.errorURL`) is `/`, so errors such
  as "signup disabled" show on the sign-in page.
- Every signed-in user has full access. No roles, no admin plugin.

### Users and entities

The Better Auth `user` table gets one extra field, `entity` (string, required,
unique, `input: false`): the kosha entity name of that person, e.g. `arjun`.

People are managed on the **Users page** (`/users`): list, add, remove. Any
signed-in user can use it (everyone is admin). Adding takes email, name and
entity. One function `createUser()`, shared by page and script, validates and
then inserts through Better Auth's `internalAdapter.createUser()` with
`emailVerified = true`, so the email is lowercased the way Google sign-in looks
it up. Validation:

- email well formed and inside `KOSHA_ALLOWED_DOMAINS` when set
- entity matches `^[a-z0-9][a-z0-9-]*$` and is not in `KOSHA_AGENT_NAMES`
  (those become agent entities)
- a duplicate email or entity is a `409`

Removing deletes the user row; sessions and accounts cascade
(`ON DELETE CASCADE`), so their pi token stops working at the next call. A user
cannot remove themselves, so the last user can never lock everyone out.
Removing a user does not touch their kosha memories or entity.

`npm run add-user -w web -- --email x@zosma.ai --name "X" --entity x` calls the
same `createUser()`. It exists only to add the first user, on devserver, before
anyone can sign in. tsx does not read `.env*` (Next does), so it takes the
service environment file: `tsx --env-file=/etc/kosha-web.env
scripts/add-user.ts`. `web/` also depends on `server-only`, which turns the
`lib/users.ts` rule above into a build error instead of a test failure.

### pi extension: device login

Better Auth's `deviceAuthorization` plugin; `validateClient` accepts only the
client id `kosha-pi`.

1. The user runs `/kosha-login` in pi. The extension requests a device code
   and prints the user code and `<url>/device`, and opens the browser.
2. The user signs in with Google if needed and approves the code on
   `/device`.
3. The extension polls the token endpoint and stores the session token in
   `~/.pi/agent/kosha-auth.json`, file mode `0600`.
4. Every API call sends `Authorization: Bearer <token>` (the `bearer` plugin).

Sessions last 30 days and roll: any use after a day extends them
(`expiresIn: 30d`, `updateAge: 1d`). A token idle for 30 days expires.

Every request has a timeout (`AbortSignal.timeout`, 10 s; `/kosha-login`
polling has its own deadline). The tools never throw, so recall never fails a
task. They return text instead:

- no token or `401`: `kosha: not signed in — run /kosha-login`
- network error, timeout or `5xx`: `kosha: server unavailable (<reason>)`

## API contract

All routes except `/api/auth/*` need a session (cookie or bearer). JSON in,
JSON out. Errors: `400 { error }` for bad input, `401 { error }` without a
session, `409 { error }` for duplicates, `500 { error }` otherwise.

**`POST /api/remember`**

```ts
// request
{
  category: "fact" | "lesson" | "howto";
  content: string;            // trimmed, 1..4000 chars
  entity?: string;            // default: the signed-in user's entity
  kind?: "human" | "agent";
  provenance: { session_id: string | null; machine: string; cwd: string; model: string | null };
                              // each string ≤ 500 chars
}
// response: RememberResult from src/remember.ts
```

The server adds `by: <user entity>` to the stored provenance, so a memory
written for an agent still records which person's session wrote it.

**`GET /api/recall?q=&entity=&category=&limit=`** — `limit` 1..50, default 10.
Response `{ results: MemoryHit[] }`.

**`GET /api/profile?entity=&category=`** — `entity` required. Response: the
`profile()` result.

**`GET /api/graph`** — response: today's `viewer/server.ts` shape
`{ entities, memories, generated_at }`, plus `by` per memory.

**`GET /api/users`** — `{ users: { id, name, email, entity, createdAt }[] }`.

**`POST /api/users`** — body `{ email, name, entity }`; `createUser()`
validation; `201 { user }`, `400` on invalid input, `409` on duplicate email or
entity.

**`DELETE /api/users/:id`** — `204`; `400` when `id` is the caller.

The extension formats these responses into the same text it returns today.

## Pages

| Route | Content |
|-------|---------|
| `/` | Google sign-in; goes to `callbackURL` or `/graph` when signed in |
| `/graph` | 3D graph of entities and memories |
| `/memories` | Search input, results table, form to add a memory |
| `/profile/[entity]` | Current entries grouped by category |
| `/device` | Enter or confirm a device code, approve or deny |
| `/users` | List people; add (email, name, entity); remove |

Memories added from the web carry provenance
`{ machine: "web", session_id: null, cwd: "", model: null }`.

## Deployment

Ports were checked on devserver on 2026-12-13: 443 already serves
`127.0.0.1:3000`, and 8443 is a public Funnel to `127.0.0.1:4100`. 8791 is free
locally and in `tailscale serve`.

- devserver, Node 22, `npm ci && npm run build -w web` in a checkout, then a
  systemd user service `kosha-web` running `next start -H 127.0.0.1 -p 8791`
  from `web/`.
- `tailscale serve --bg --https=8791 http://127.0.0.1:8791` publishes it as
  `https://devserver.tail3ff43a.ts.net:8791`, tailnet only (no Funnel). Google
  needs https and a real domain for the redirect URI; `ts.net` qualifies.
  Binding to localhost makes "Tailscale only" true.
- Google redirect URI:
  `https://devserver.tail3ff43a.ts.net:8791/api/auth/callback/google`.
- Auth tables are created once with `npx auth@<better-auth version> migrate`
  (the old `@better-auth/cli` stops at 1.4); kosha tables keep `npm run migrate`.

## Database lockdown

The live database, checked on devserver: container `company-brain-db`, image
`pgvector/pgvector:0.8.7-pg18-trixie`, listening on `100.98.23.124:5435`, user
and database `brain`, data in the unnamed Docker volume `ad915865…` mounted at
`/var/lib/postgresql`. `CONTEXT.md` is wrong about image, port, user, database,
password and dimension; `docs/setup.md` only about the container name. Phase 1
fixes both docs.

1. Dump the database and record row counts per table.
2. Recreate the container with the port bound to `127.0.0.1:5435`, mounting the
   same volume (`-v ad915865…:/var/lib/postgresql`); a plain `docker run`
   would start empty. Compare row counts with step 1.
3. Rotate the password and update `KOSHA_DSN` in the service environment.
4. Remove the DSN and password from `docs/setup.md` and every spec.

`migrate`, `backfill` and `add-user` run on devserver only. Backfill from
another machine = copy its session JSONL to devserver, then run backfill there
with `--entity`.

## Phases

One spec, three phases, each shippable:

1. **Web + auth + API** — extensionless imports, workspace, core changes,
   `create-next-app` + `shadcn init`, Better Auth, pages, API routes, Users
   page, add-user, service and `tailscale serve`, `CONTEXT.md` and
   `docs/setup.md` database facts fixed. The direct-DB extension keeps working
   meanwhile.
2. **Extension API mode** — HTTP client, `/kosha-login`, token store; the
   extension stops importing `src/db`.
3. **Lockdown** — the four steps above, only after phase 2 works on every
   team machine (until then 5435 stays open on the tailnet); docs (`setup.md`,
   `AGENTS.md`, `CONTEXT.md`) rewritten for the new setup.

## Testing

- The root `vitest.config.ts` only includes `tests/**/*.test.ts`, so
  `npm test` gains a second project for `web` (or `web/vitest.config.mts` runs
  on its own and `npm test` chains both), with `resolve.tsconfigPaths: true` so
  `@/` and `@kosha/` resolve. The moved graph test lives at
  `web/src/lib/graph.test.ts`.
- Unit (vitest, no DB): config without `self`; `remember` without entity
  throws; API input validation, including provenance length; `getUser` maps a
  session to its entity and returns null without one; `createUser()` rejects
  bad email, out-of-list domain, bad entity and agent names, and maps a
  duplicate email or entity to 409; delete-self is refused; extension client
  formats responses, maps 401 to the sign-in text and network error, timeout
  and 5xx to the unavailable text; token file written with mode `0600`; graph
  builder.
- Manual on devserver: unknown Google account is rejected; pre-created user
  signs in; a page opened while signed out returns to that page after sign-in;
  `/kosha-login` from a second machine with no `dsn`, then
  remember/recall/profile succeed; a bearer call without a token gets `401`
  JSON, not a redirect; after lockdown, `psql` from the laptop to
  devserver:5435 is refused and row counts match the dump.

## Out of scope

Roles and per-entity visibility, self-signup, public internet access, mobile
layout, live updates, a hosted backfill API, a history view of superseded
memories.
