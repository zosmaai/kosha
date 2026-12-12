# Kosha Web — Phase 1: Web app, auth, API — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Next.js app in `web/` where team members sign in with Google, browse and write kosha memories through HTTP API routes, manage people on `/users`, and run kosha without database credentials.

**Architecture:** `web/` is a stock `create-next-app` project inside the existing npm workspace, importing core modules through a tsconfig alias instead of a package dependency. Better Auth owns the `user`/`session`/`account` tables in the same Postgres database; every page and API route calls `getUser()` itself (no `proxy.ts`). The pi extension keeps using the database directly until phase 2.

**Tech Stack:** Next.js 16 (App Router, React 19), Tailwind v4, shadcn/ui (look only), ui-sdk (interactive components), Better Auth 1.7.30 with `bearer` + `deviceAuthorization`, `pg`, vitest.

**Roadmap:** None — the design doc `docs/superpowers/specs/2026-12-13-kosha-web-design.md` holds the three phases; this plan is phase 1 only.

**Phase:** Phase 1: Web + auth + API

---

## Before you start

Read `docs/superpowers/specs/2026-12-13-kosha-web-design.md` (the spec) and `AGENTS.md`. The spec is the source of truth; this plan is its execution order.

Two facts that will otherwise waste an hour:

- **Cache Components.** `create-next-app@16` turns on `cacheComponents` by default. With it, a page awaiting `cookies()` outside `<Suspense>` fails `next build`. Task 2 passes `--no-cache-components`; never remove that flag.
- **Imports have no `.js` suffix.** Turbopack does not map `./x.js` to `./x.ts`. Task 1 fixes this for the whole repo; do it first or nothing in `web/` compiles.

Every task ends green: `npm run typecheck && npm test` at the repo root, plus `npx tsc --noEmit` inside `web/` once it exists.

---

## Task 1: Drop `.js` suffixes from relative imports

**Files:**
- Modify: every `.ts` file under `src/`, `extensions/`, `scripts/`, `tests/`, `viewer/` (62 specifiers)

- [ ] **Step 1: Confirm the count before changing anything**

```bash
cd /home/arjun/code/pi-packages/kosha
grep -rEo 'from "\.{1,2}/[^"]*\.js"' src extensions scripts tests viewer | wc -l
```

Expected: `62`.

- [ ] **Step 2: Rewrite the specifiers**

```bash
node -e '
const {readdirSync,readFileSync,writeFileSync,statSync}=require("fs");
const walk=(d)=>readdirSync(d).flatMap((f)=>{const p=`${d}/${f}`;return statSync(p).isDirectory()?walk(p):[p]});
let n=0;
for (const file of ["src","extensions","scripts","tests","viewer"].flatMap(walk).filter(f=>f.endsWith(".ts"))) {
  const before=readFileSync(file,"utf8");
  const after=before.replace(/(from\s+"\.{1,2}\/[^"]*)\.js"/g, "$1\"");
  if (after!==before) { writeFileSync(file,after); n++; }
}
console.log(`rewrote ${n} files`);
'
```

- [ ] **Step 3: Verify nothing is left and the suite still passes**

```bash
grep -rEo 'from "\.{1,2}/[^"]*\.js"' src extensions scripts tests viewer | wc -l   # expect 0
npm run typecheck && npm test
```

Expected: typecheck clean, all tests pass. No test file changes — this is a mechanical rewrite.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "Drop .js suffixes from relative imports (Turbopack does not map them)"
```

---

## Task 2: Scaffold `web/` and make the root a workspace

**Files:**
- Create: `web/` (generated), `web/vitest.config.mts`
- Modify: `package.json`, `web/tsconfig.json`, `web/src/app/globals.css`, `web/package.json`

- [ ] **Step 1: Add the workspace and the package `files` field to the root**

In `package.json`, after `"engines"`, add:

```json
  "workspaces": ["web"],
  "files": ["src", "extensions", "scripts", "README.md"],
```

Then run the generator:

```bash
cd /home/arjun/code/pi-packages/kosha
npx create-next-app@latest web --ts --tailwind --eslint --app --src-dir \
  --import-alias "@/*" --use-npm --disable-git --no-agent-feedback \
  --no-agents-md --no-cache-components --no-react-compiler --yes
```

Expected: `web/src/app/{layout.tsx,page.tsx,globals.css}` exists, `web/package.json` exists, **no** `web/package-lock.json` (the workspace owns it), and `web/AGENTS.md` does **not** exist.

- [ ] **Step 2: Verify Cache Components really is off**

```bash
grep -n "cacheComponents\|reactCompiler" web/next.config.ts || echo "off — correct"
```

Expected: `off — correct`. If the lines are present, the flag did not apply; delete them from `web/next.config.ts` before continuing.

- [ ] **Step 3: Add shadcn and the runtime dependencies**

```bash
cd /home/arjun/code/pi-packages/kosha/web
npx shadcn@latest init -d -y --base ui-sdk
npx shadcn@latest add card table badge separator -y
npm i -E @ui-sdk/react@0.1.0-beta.25 @ui-sdk/core@0.1.0-beta.25 \
  better-auth@1.7.30 3d-force-graph@1.80.3 three@0.187.0 server-only pg
npm i -D -E @types/three @types/pg vitest tsx
npm run build
```

`pg`, `vitest` and `tsx` already exist at the root and hoist, so this only declares what `web/` imports — `vitest.config.mts` and `scripts/add-user.ts` must not lean on a hoist that `npm ci -w web` would not create.

Expected: `build` succeeds; `web/components.json` has `"style": "ui-sdk-nova"`; `web/package.json` pins exact versions (no `^`); `node -e "console.log(require('./package.json').dependencies)"` lists `pg`.

- [ ] **Step 4: Fix `globals.css` import order**

Replace the first lines of `web/src/app/globals.css` so the ui-sdk layer stylesheet is first and `web.css` follows Tailwind. Keep everything from the shadcn token block onward untouched:

```css
@import "@ui-sdk/core/layer.css";
@import "tailwindcss";
@import "@ui-sdk/core/web.css" layer(components);
```

- [ ] **Step 5: Add the `@kosha/*` alias**

In `web/tsconfig.json`, inside `compilerOptions.paths`, next to `"@/*": ["./src/*"]`:

```json
      "@kosha/*": ["../src/*"]
```

Do not add `../src` to `include` — `tsc` follows the imports on its own.

```bash
cd /home/arjun/code/pi-packages/kosha/web && npx tsc --noEmit
```

Expected: exit 0.

- [ ] **Step 6: Add the web test config**

Create `web/vitest.config.mts` (`.mts`, because `web/package.json` has no `"type": "module"`):

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { include: ["src/**/*.test.ts", "src/**/*.test.tsx"], environment: "node" },
});
```

Add to `web/package.json` scripts: `"test": "vitest run"`, `"typecheck": "tsc --noEmit"`.

In the root `package.json`, change `"test": "vitest run"` to:

```json
    "test": "vitest run && npm test -w web",
    "typecheck": "tsc --noEmit && npm run typecheck -w web",
```

```bash
cd /home/arjun/code/pi-packages/kosha && npm test && npm run typecheck
```

Expected: root suite green, web reports "no test files found" — that is an error in vitest by default, so add `--passWithNoTests` to `web`'s `test` script for now and remove it in Task 5 when the first web test lands.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "Scaffold web/ with create-next-app, shadcn ui-sdk base, workspace wiring"
```

---

## Task 3: `src/config.ts` — `self` optional, `allowedDomains` added

**Files:**
- Modify: `src/config.ts:1-86`, `tests/config.test.ts:20-70`, `tests/remember.test.ts:8-16`,
  `tests/backfill.test.ts:7-16`, `tests/extension.test.ts:5-14`

- [ ] **Step 1: Update the failing config test**

In `tests/config.test.ts`, replace the "missing" expectation (currently line 60-63) with:

```ts
  it("does not require self", () => {
    const cwd = project({ kosha: { ...base, self: undefined } });
    expect(loadConfig(cwd, {}).self).toBeUndefined();
  });

  it("reads allowedDomains from the environment", () => {
    const cfg = loadConfig(project({ kosha: base }), { KOSHA_ALLOWED_DOMAINS: "zosma.ai, acme.dev" });
    expect(cfg.allowedDomains).toEqual(["zosma.ai", "acme.dev"]);
  });
```

and change the existing missing-keys assertion to:

```ts
      /endpoint.*llmModel.*embeddingModel.*embeddingDim/s,
```

- [ ] **Step 2: Run it to see it fail**

```bash
npx vitest run tests/config.test.ts -t "does not require self"
```

Expected: FAIL — `loadConfig` throws for the missing `self`.

- [ ] **Step 3: Change the config**

In `src/config.ts`: add `allowedDomains: string[]` to `KoshaConfig`, make `self` optional (`self?: string`), drop `"self"` from `REQUIRED`, and add:

```ts
  const allowedDomains = (env.KOSHA_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
```

then include `allowedDomains` in the returned object. Keep `loadDsn` for now — Task 9 removes it with the viewer.

`allowedDomains` is required, so every other `KoshaConfig` literal stops compiling: add `allowedDomains: [],` to the literals in `tests/backfill.test.ts` (line 9) and `tests/extension.test.ts` (line 6), and to the one in `tests/remember.test.ts` (line 7, which Step 5 also edits). Missing any of the three fails `npm run typecheck` in Step 7 and every later task.

- [ ] **Step 4: Run the tests**

```bash
npx vitest run tests/config.test.ts
```

Expected: PASS.

- [ ] **Step 5: Make `remember` throw on a missing entity**

In `tests/remember.test.ts` add:

```ts
  it("throws when neither input.entity nor cfg.self is set", async () => {
    const noSelf = { ...cfg, self: undefined } as KoshaConfig;
    await expect(
      remember(
        { db: dbWith({}), cfg: noSelf, embed, judge: async () => ({ action: "insert" }), provenance },
        { category: "fact", content: "x" },
      ),
    ).rejects.toThrow("no entity");
  });
```

```bash
npx vitest run tests/remember.test.ts -t "throws when neither"
```

Expected: FAIL.

- [ ] **Step 6: Implement it**

In `src/remember.ts`, replace the `resolveEntity` call:

```ts
  const entity = input.entity ?? cfg.self;
  if (!entity) throw new Error("no entity");
  const entityId = await resolveEntity(db, entity, cfg.agentNames, input.kind);
```

- [ ] **Step 7: Full suite and commit**

```bash
npm run typecheck && npm test
git add -A && git commit -m "config: self optional, allowedDomains from env; remember requires an entity"
```

---

## Task 4: `by` in provenance

**Files:**
- Modify: `src/remember.ts:6-12`, `tests/remember.test.ts`

- [ ] **Step 1: Write the failing test**

In `tests/remember.test.ts`, inside the existing insert case, capture the insert params. Add:

```ts
  it("stores provenance.by when the caller supplies one", async () => {
    let sent: unknown[] = [];
    const db = new FakeDb((sql, params) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("ORDER BY embedding")) return [];
      if (sql.includes("INSERT INTO memories")) {
        sent = params ?? [];
        return [{ id: "new" }];
      }
      return [];
    });
    await remember(
      { db, cfg, embed, judge: async () => ({ action: "insert" }), provenance: { ...provenance, by: "arjun" } },
      { category: "fact", content: "Accounting closes on the 5th." },
    );
    expect(JSON.parse(sent[4] as string)).toMatchObject({ by: "arjun" });
  });
```

- [ ] **Step 2: Run it**

```bash
npx vitest run tests/remember.test.ts -t "provenance.by" && npx tsc --noEmit
```

Expected: vitest **passes** — it strips types, and `provenance` is spread into the JSONB column at runtime already. The failure is `tsc`: `by` is not in `Provenance`, so the literal is rejected and the run exits non-zero. That is what this step is for; do not expect a red test.

- [ ] **Step 3: Add the field**

In `src/remember.ts`:

```ts
export interface Provenance {
  session_id: string | null;
  machine: string;
  cwd: string;
  model: string | null;
  by?: string;
  dedup: "run" | "skipped";
}
```

No other change: `provenance` is spread into the JSONB column already.

- [ ] **Step 4: Run it, then the suite**

```bash
npx vitest run tests/remember.test.ts && npm run typecheck && npm test
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "remember: optional provenance.by records which person wrote a memory"
```

---

## Task 5: `createUser()` — validation and insert

**Files:**
- Create: `web/src/lib/pool.ts`, `web/src/lib/users.ts`, `web/src/lib/users.test.ts`
- Test: `web/src/lib/users.test.ts`

- [ ] **Step 1: Write the failing test**

Create `web/src/lib/users.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { DuplicateUserError, UserInputError, createUser, validateNewUser } from "./users";

const opts = { allowedDomains: ["zosma.ai"], agentNames: ["pm-agent"] };

describe("validateNewUser", () => {
  it("lowercases the email and returns the entity as given", () => {
    expect(validateNewUser({ email: "Arjun@Zosma.ai", name: "Arjun", entity: "arjun" }, opts)).toEqual({
      email: "arjun@zosma.ai",
      name: "Arjun",
      entity: "arjun",
    });
  });

  it("rejects a malformed email", () => {
    expect(() => validateNewUser({ email: "nope", name: "X", entity: "x" }, opts)).toThrow(UserInputError);
  });

  it("rejects an email outside the allowed domains", () => {
    expect(() => validateNewUser({ email: "x@evil.dev", name: "X", entity: "x" }, opts)).toThrow(
      /outside the allowed domains/,
    );
  });

  it("allows any domain when none is configured", () => {
    expect(validateNewUser({ email: "x@evil.dev", name: "X", entity: "x" }, { ...opts, allowedDomains: [] }).entity).toBe("x");
  });

  it("rejects a bad entity name and an agent name", () => {
    expect(() => validateNewUser({ email: "x@zosma.ai", name: "X", entity: "X Y" }, opts)).toThrow(UserInputError);
    expect(() => validateNewUser({ email: "x@zosma.ai", name: "X", entity: "PM-Agent" }, opts)).toThrow(
      /agent name/,
    );
  });
});

describe("createUser", () => {
  const row = { id: "u1", name: "X", email: "x@zosma.ai", entity: "x", createdAt: new Date(0) };

  it("inserts a verified user row", async () => {
    const seen: unknown[][] = [];
    const pool = {
      query: async (_sql: string, params: unknown[]) => {
        seen.push(params);
        return { rows: [row] };
      },
    };
    await createUser(pool as never, { email: "X@zosma.ai", name: "X", entity: "x" }, opts);
    // params are [id, name, email, emailVerified, entity, now]
    expect(seen[0][2]).toBe("x@zosma.ai");
    expect(seen[0][3]).toBe(true); // emailVerified
  });

  it("maps a unique violation to DuplicateUserError", async () => {
    const pool = {
      query: async () => {
        throw Object.assign(new Error("dup"), { code: "23505" });
      },
    };
    await expect(createUser(pool as never, { email: "x@zosma.ai", name: "X", entity: "x" }, opts)).rejects.toBeInstanceOf(
      DuplicateUserError,
    );
  });
});
```

- [ ] **Step 2: Run it**

```bash
cd /home/arjun/code/pi-packages/kosha/web && npx vitest run src/lib/users.test.ts
```

Expected: FAIL — `./users` does not exist.

- [ ] **Step 3: Create the pool**

`web/src/lib/pool.ts` (no `server-only`: `tsx` runs `add-user.ts` through it):

```ts
import pg from "pg";

let pool: pg.Pool | undefined;

/** One pool per process; KOSHA_DSN is the same DSN the core modules use. */
export function getPool(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: process.env.KOSHA_DSN, max: 4 });
  return pool;
}
```

- [ ] **Step 4: Create `users.ts`**

`web/src/lib/users.ts`:

```ts
import { randomUUID } from "node:crypto";
import type pg from "pg";

export class UserInputError extends Error {}
export class DuplicateUserError extends Error {}

export interface NewUserInput {
  email: string;
  name: string;
  entity: string;
}

export interface CreatedUser {
  id: string;
  name: string;
  email: string;
  entity: string;
  createdAt: Date;
}

const ENTITY_RE = /^[a-z0-9][a-z0-9-]*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateNewUser(
  input: NewUserInput,
  opts: { allowedDomains: string[]; agentNames: string[] },
): NewUserInput {
  const email = (input.email ?? "").trim().toLowerCase();
  const name = (input.name ?? "").trim();
  const entity = (input.entity ?? "").trim().toLowerCase();

  if (!EMAIL_RE.test(email)) throw new UserInputError("email is not well formed");
  const domain = email.split("@")[1];
  const allowed = opts.allowedDomains.map((d) => d.toLowerCase());
  if (allowed.length > 0 && !allowed.includes(domain)) {
    throw new UserInputError(`email ${domain} is outside the allowed domains: ${allowed.join(", ")}`);
  }
  if (!name) throw new UserInputError("name is empty");
  if (!ENTITY_RE.test(entity)) throw new UserInputError("entity must match ^[a-z0-9][a-z0-9-]*$");
  const agents = opts.agentNames.map((a) => a.trim().toLowerCase().replace(/\s+/g, "-"));
  if (agents.includes(entity)) throw new UserInputError(`${entity} is a configured agent name`);
  return { email, name, entity };
}

export async function createUser(
  pool: Pick<pg.Pool, "query">,
  input: NewUserInput,
  opts: { allowedDomains: string[]; agentNames: string[] },
): Promise<CreatedUser> {
  const clean = validateNewUser(input, opts);
  const now = new Date();
  try {
    const { rows } = await pool.query<CreatedUser>(
      `INSERT INTO "user" (id, name, email, "emailVerified", entity, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $6)
       RETURNING id, name, email, entity, "createdAt"`,
      [randomUUID(), clean.name, clean.email, true, clean.entity, now],
    );
    return rows[0];
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      throw new DuplicateUserError("a user with that email or entity already exists");
    }
    throw error;
  }
}
```

- [ ] **Step 5: Run the test**

```bash
npx vitest run src/lib/users.test.ts
```

Expected: PASS (7 tests: 5 for `validateNewUser`, 2 for `createUser`).

- [ ] **Step 6: Turn off `--passWithNoTests` and run both suites**

Remove `--passWithNoTests` from `web`'s `test` script in `web/package.json`.

```bash
cd /home/arjun/code/pi-packages/kosha && npm test
```

Expected: root suite green, 7 web tests green.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "web: createUser with domain, entity and agent-name validation"
```

---

## Task 6: Better Auth, the auth route, and the sign-in page

**Files:**
- Create: `web/src/lib/auth.ts`, `web/src/lib/auth-client.ts`, `web/src/lib/paths.ts`,
  `web/src/app/api/auth/[...all]/route.ts`, `web/src/components/sign-in-button.tsx`
- Modify: `web/src/app/page.tsx`, `web/.env.local.example`

- [ ] **Step 1: Confirm the provider options this version actually supports**

The workspace hoists everything into the root `node_modules`, so `web/node_modules/better-auth` does not exist. Use `$(npm root)`:

```bash
cd /home/arjun/code/pi-packages/kosha/web
R=$(npm root)
grep -rln "disableSignUp" "$R/better-auth/dist" | head -3
grep -rn "hd?:\|hd:" "$R/@better-auth/core/dist" 2>/dev/null | head -5
```

Expected: `disableSignUp` is found on the social provider config, and `hd` appears in the core typings. If no `hd` option is listed, **omit `hd`** — `disableSignUp` plus `createUser()`'s domain check already refuse strangers, and the spec's `hd` sentence is a belt-and-braces detail, not a behaviour change.

- [ ] **Step 2: Write `auth.ts`**

```ts
import { betterAuth } from "better-auth";
import { bearer, deviceAuthorization } from "better-auth/plugins";
import { getPool } from "./pool";

const domains = (process.env.KOSHA_ALLOWED_DOMAINS ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: getPool(),
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      disableSignUp: true,
      ...(domains.length === 1 ? { hd: domains[0] } : {}),
    },
  },
  user: {
    additionalFields: {
      entity: { type: "string", required: true, unique: true, input: false },
    },
  },
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
  plugins: [bearer(), deviceAuthorization({ validateClient: (clientId) => clientId === "kosha-pi" })],
  onAPIError: { errorURL: "/" },
});
```

If TypeScript rejects `hd`, delete that spread — that is the only unsupported piece.

`required: true` is safe because `disableSignUp` means social sign-in never inserts a user; `unique` is what gives `createUser()` a `23505` to map to `DuplicateUserError`. Check the generated DDL in Step 6 actually says `entity` is `NOT NULL` and `UNIQUE` — the field options are what produce it, and a nullable `entity` would silently allow two people to share one entity.

- [ ] **Step 3: Add the route handler**

`web/src/app/api/auth/[...all]/route.ts`:

```ts
import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth";

export const { GET, POST } = toNextJsHandler(auth);
```

- [ ] **Step 4: Write the sign-in page**

`web/src/app/page.tsx`:

```tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { safePath } from "@/lib/paths";
import { SignInButton } from "@/components/sign-in-button";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ callbackURL?: string; error?: string }>;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  const { callbackURL, error } = await searchParams;
  if (session) redirect(safePath(callbackURL) ?? "/graph");

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-8">
      <h1 className="text-2xl font-semibold">kosha</h1>
      <p className="text-muted-foreground text-sm">
        Company memory. Sign in with your work Google account.
      </p>
      {error ? (
        <p className="text-sm text-red-500">
          Sign-in was refused: {error === "signup_disabled" ? "sign-up is disabled — ask an admin to add you" : error}
        </p>
      ) : null}
      <SignInButton callbackURL={safePath(callbackURL) ?? "/graph"} />
    </main>
  );
}
```

`safePath` goes in its own module, not in `page.tsx` — App Router type-checks a page's exports and fails the build with `"safePath" is not a valid Page export field`.

`web/src/lib/paths.ts`:

```ts
export function safePath(value: string | undefined): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  // Browsers fold `\` to `/`, so `/?callbackURL=/\evil.com` is a protocol-relative redirect.
  if (new URL(value, "http://x").origin !== "http://x") return null;
  return value;
}
```

`web/src/components/sign-in-button.tsx`. The route is **POST only** — a `GET` to `/api/auth/sign-in/social` returns 404, so the button must go through the client:

`web/src/lib/auth-client.ts`:

```ts
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({ baseURL: process.env.NEXT_PUBLIC_BETTER_AUTH_URL });
```

```tsx
"use client";

import { Button } from "@ui-sdk/react/button";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function SignInButton({ callbackURL }: { callbackURL: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const { error } = await authClient.signIn.social({ provider: "google", callbackURL });
        if (error) {
          setBusy(false);
          // POST-level failures only. disableSignUp is enforced at the OAuth
          // callback, which lands on the sign-in page as /?error=signup_disabled.
          window.location.assign(`/?error=${encodeURIComponent(error.message ?? "sign-in failed")}`);
        }
      }}
    >
      {busy ? "Redirecting…" : "Continue with Google"}
    </Button>
  );
}
```

`callbackURL` is same-origin-relative and `safePath` has already rejected absolute and `//` values, so no `trustedOrigins` entry is needed for it. Add `NEXT_PUBLIC_BETTER_AUTH_URL=http://localhost:3000` to `web/.env.local.example` in Step 5.

- [ ] **Step 5: Write the env example**

`web/.env.local.example`:

```
KOSHA_DSN=postgres://brain:brain@127.0.0.1:5435/brain
KOSHA_ENDPOINT=http://100.73.184.79:8001/v1
KOSHA_LLM_MODEL=
KOSHA_EMBEDDING_MODEL=
KOSHA_EMBEDDING_DIM=
KOSHA_AGENT_NAMES=
KOSHA_ALLOWED_DOMAINS=zosma.ai
KOSHA_GLOBAL_SETTINGS=/dev/null
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=http://localhost:3000
NEXT_PUBLIC_BETTER_AUTH_URL=http://localhost:3000
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
```

`BETTER_AUTH_URL` is read on the server and must match the origin the browser sees; `NEXT_PUBLIC_BETTER_AUTH_URL` is the same value for the client bundle. On devserver both become `https://devserver.tail3ff43a.ts.net:8791` (Task 14 Step 4).

Add `web/.gitignore` entry for `.env.local` if the generator did not already ignore it: `grep -n env web/.gitignore`.

- [ ] **Step 6: Create the auth tables**

The CLI ships separately from the library. `npx auth@1.7.30` **is** the right package: it exists on npm with bins `auth` and `better-auth`, depends on `better-auth@1.7.30`, and is what the spec means by `npx auth@<better-auth version> migrate`. `@better-auth/cli@1.4.21` is the older line and stops at 1.4.

No throwaway config is needed, and none works: passing the DSN as a **string** (`database: process.env.KOSHA_DSN`) makes both CLIs fail with `Cannot use 'in' operator to search for 'db' in postgres://…`. The real `auth.ts` passes a `pg.Pool`, which both CLIs introspect correctly. Run it from `web/` with `.env.local` loaded and it applies the DDL itself:

```bash
cd /home/arjun/code/pi-packages/kosha/web
set -a && . ./.env.local && set +a
npx -y auth@1.7.30 migrate --config ./src/lib/auth.ts -y
```

To read the SQL first instead of applying it, swap `migrate` for `generate --output /tmp/kosha-auth.sql`; `generate` **writes** the file and prints nothing, so read `/tmp/kosha-auth.sql` afterwards rather than looking for console output.

Verify the applied schema on devserver — `entity` must be `NOT NULL` and `UNIQUE`, and the cascade must be there:

```bash
psql "$KOSHA_DSN" -c '\d "user"' && psql "$KOSHA_DSN" -c '\d "session"' && psql "$KOSHA_DSN" -c '\d "account"'
```

Expected: `user`, `session`, `account`, `verification`, `deviceCode`; `user.entity` `not null` + a `unique` constraint; `session.userId` and `account.userId` `ON DELETE CASCADE`. The cascade is what `/api/users/[id]`'s delete relies on. If anything disagrees, the sign-in walk in Task 14 Step 6 is what catches it.

- [ ] **Step 7: Build and commit**

`cp web/.env.local.example web/.env.local` and fill `KOSHA_DSN`, `BETTER_AUTH_SECRET` (`openssl rand -base64 32`), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. A build without the secret still succeeds in Next 16.5.1, but only after `betterAuth()` logs a `BetterAuthError` at import time — that noise is the only warning you get, so set the file first.

```bash
npm run build && npm run typecheck
cd /home/arjun/code/pi-packages/kosha && git add -A && git commit -m "web: Better Auth with Google, disableSignUp, bearer + device authorization"
```

---

## Task 7: `getUser()`

**Files:**
- Create: `web/src/lib/session.ts`, `web/src/lib/session.test.ts`

- [ ] **Step 1: Write the failing test**

`web/src/lib/session.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { getUser } from "./session";

const headers = new Headers();

describe("getUser", () => {
  it("returns null without a session", async () => {
    expect(await getUser(headers, { getSession: async () => null })).toBeNull();
  });

  it("maps a session to the user's entity", async () => {
    const api = {
      getSession: async () => ({ user: { id: "u1", name: "A", email: "a@zosma.ai", entity: "arjun" } }),
    };
    expect(await getUser(headers, api)).toEqual({ id: "u1", name: "A", email: "a@zosma.ai", entity: "arjun" });
  });

  it("returns null when the row has no entity", async () => {
    const api = { getSession: async () => ({ user: { id: "u1", name: "A", email: "a@zosma.ai" } }) };
    expect(await getUser(headers, api)).toBeNull();
  });
});
```

- [ ] **Step 2: Run it**

```bash
cd /home/arjun/code/pi-packages/kosha/web && npx vitest run src/lib/session.test.ts
```

Expected: FAIL — `./session` does not exist.

- [ ] **Step 3: Implement it**

`web/src/lib/session.ts`:

```ts
import { auth } from "./auth";

export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  entity: string;
}

interface SessionApi {
  getSession(input: { headers: Headers }): Promise<{ user: Record<string, unknown> } | null>;
}

/**
 * Cookie sessions and bearer tokens both arrive as headers; the bearer plugin
 * turns the latter into a session. Kept injectable so tests need no database.
 */
export async function getUser(headers: Headers, api: SessionApi = auth.api as unknown as SessionApi): Promise<CurrentUser | null> {
  const session = await api.getSession({ headers });
  const user = session?.user;
  if (!user || typeof user.entity !== "string" || !user.entity) return null;
  return {
    id: String(user.id),
    name: String(user.name ?? ""),
    email: String(user.email ?? ""),
    entity: user.entity,
  };
}
```

- [ ] **Step 4: Run it**

```bash
npx vitest run src/lib/session.test.ts && npx tsc --noEmit
```

Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "web: getUser maps a cookie or bearer session to its kosha entity"
```

---

## Task 8: API routes for remember, recall and profile

**Files:**
- Create: `web/src/lib/http.ts`, `web/src/lib/validate.ts`, `web/src/lib/validate.test.ts`,
  `web/src/app/api/remember/route.ts`, `web/src/app/api/recall/route.ts`, `web/src/app/api/profile/route.ts`
- Modify: `web/src/lib/kosha.ts` (create)

- [ ] **Step 1: Write the failing validation test**

`web/src/lib/validate.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { BadInput, parseRecall, parseRemember } from "./validate";

describe("parseRemember", () => {
  it("accepts a minimal body", () => {
    expect(
      parseRemember({ category: "fact", content: "hello", provenance: { machine: "web", session_id: null, cwd: "", model: null } }),
    ).toMatchObject({ category: "fact", content: "hello" });
  });

  it("rejects an unknown category and empty content", () => {
    expect(() => parseRemember({ category: "chat", content: "x", provenance: { machine: "web" } } as never)).toThrow(BadInput);
    expect(() => parseRemember({ category: "fact", content: "  ", provenance: { machine: "web" } } as never)).toThrow(BadInput);
  });

  it("rejects provenance fields over 500 chars", () => {
    expect(() =>
      parseRemember({
        category: "fact",
        content: "x",
        provenance: { machine: "m".repeat(501), session_id: null, cwd: "", model: null },
      } as never),
    ).toThrow(/500/);
  });
});

describe("parseRecall", () => {
  it("clamps the limit and defaults it to 10", () => {
    const url = new URL("http://x/api/recall?q=a");
    expect(parseRecall(url).limit).toBe(10);
    expect(parseRecall(new URL("http://x/api/recall?q=a&limit=999")).limit).toBe(50);
    expect(parseRecall(new URL("http://x/api/recall?q=a&limit=0")).limit).toBe(1);
  });

  it("requires a query", () => {
    expect(() => parseRecall(new URL("http://x/api/recall"))).toThrow(BadInput);
  });
});
```

- [ ] **Step 2: Run it**

```bash
cd /home/arjun/code/pi-packages/kosha/web && npx vitest run src/lib/validate.test.ts
```

Expected: FAIL — `./validate` does not exist.

- [ ] **Step 3: Implement validation and the HTTP helpers**

`web/src/lib/http.ts`:

```ts
import { DuplicateUserError, UserInputError } from "./users";
import { BadInput } from "./validate";

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/** Maps our error types to the statuses the spec promises. */
export function errorResponse(error: unknown): Response {
  if (error instanceof BadInput || error instanceof UserInputError) return json({ error: error.message }, 400);
  if (error instanceof DuplicateUserError) return json({ error: error.message }, 409);
  // Never echo internal text (DSN, SQL, LLM endpoint) to callers.
  console.error(error);
  return json({ error: "internal error" }, 500);
}
```

`web/src/lib/validate.ts`:

```ts
import { CATEGORIES, type Category } from "@kosha/types";

export class BadInput extends Error {}

export interface RememberBody {
  category: Category;
  content: string;
  entity?: string;
  kind?: "human" | "agent";
  provenance: { session_id: string | null; machine: string; cwd: string; model: string | null };
}

const MAX = 500;

function str(value: unknown, field: string, max = MAX): string {
  if (typeof value !== "string") throw new BadInput(`${field} must be a string`);
  if (value.length > max) throw new BadInput(`${field} must be at most ${max} characters`);
  return value;
}

export function parseRemember(body: Record<string, unknown>): RememberBody {
  const category = body.category;
  if (typeof category !== "string" || !CATEGORIES.includes(category as Category)) {
    throw new BadInput(`category must be one of ${CATEGORIES.join(", ")}`);
  }
  const content = str(body.content, "content", 4000).trim();
  if (!content) throw new BadInput("content is empty");
  const provenance = (body.provenance ?? {}) as Record<string, unknown>;
  const clean = {
    session_id: provenance.session_id === null || provenance.session_id === undefined ? null : str(provenance.session_id, "provenance.session_id"),
    machine: str(provenance.machine ?? "web", "provenance.machine"),
    cwd: str(provenance.cwd ?? "", "provenance.cwd"),
    model: provenance.model === null || provenance.model === undefined ? null : str(provenance.model, "provenance.model"),
  };
  const out: RememberBody = { category: category as Category, content, provenance: clean };
  if (body.entity !== undefined) out.entity = str(body.entity, "entity", 200);
  if (body.kind === "human" || body.kind === "agent") out.kind = body.kind;
  return out;
}

export function parseRecall(url: URL): { query: string; entity?: string; category?: Category; limit: number } {
  const query = (url.searchParams.get("q") ?? "").trim();
  if (!query) throw new BadInput("q is required");
  const rawLimit = Number(url.searchParams.get("limit") ?? 10);
  const limit = Math.min(50, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 10));
  const entity = url.searchParams.get("entity") ?? undefined;
  const rawCategory = url.searchParams.get("category");
  const category = rawCategory && CATEGORIES.includes(rawCategory as Category) ? (rawCategory as Category) : undefined;
  return { query, entity, category, limit };
}
```

- [ ] **Step 4: Run the validation tests**

```bash
npx vitest run src/lib/validate.test.ts
```

Expected: PASS.

- [ ] **Step 5: Add the server-only deps module**

`web/src/lib/kosha.ts`:

```ts
import "server-only";
import { loadConfig, type KoshaConfig } from "@kosha/config";
import { createDb, type Db } from "@kosha/db";
import { createEmbedder, type Embedder } from "@kosha/embed";
import { createJudge, type Judge } from "@kosha/llm";

interface Deps {
  cfg: KoshaConfig;
  db: Db;
  embed: Embedder;
  judge: Judge;
}

let cached: Deps | undefined;

/** One config read and pool per process; the service env is the only source. */
export function koshaDeps(): Deps {
  if (cached) return cached;
  const cfg = loadConfig(process.cwd(), process.env);
  cached = { cfg, db: createDb(cfg.dsn), embed: createEmbedder(cfg), judge: createJudge(cfg) };
  return cached;
}
```

Check the real export names before writing: `grep -n "^export" src/embed.ts src/llm.ts`.

- [ ] **Step 6: Write the three routes**

`web/src/app/api/remember/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { parseRemember } from "@/lib/validate";
import { remember } from "@kosha/remember";

export async function POST(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    const body = parseRemember((await request.json()) as Record<string, unknown>);
    const result = await remember(
      { ...koshaDeps(), provenance: { ...body.provenance, by: user.entity } },
      { category: body.category, content: body.content, entity: body.entity, kind: body.kind },
    );
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
```

`web/src/app/api/recall/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { parseRecall } from "@/lib/validate";
import { recall } from "@kosha/recall";

export async function GET(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { query, entity, category, limit } = parseRecall(new URL(request.url));
    const { db, embed } = koshaDeps();
    return json({ results: await recall({ db, embed }, { query, entity, category, limit }) });
  } catch (error) {
    return errorResponse(error);
  }
}
```

`web/src/app/api/profile/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { BadInput } from "@/lib/validate";
import { CATEGORIES, type Category } from "@kosha/types";
import { profile } from "@kosha/profile";

export async function GET(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const url = new URL(request.url);
    const entity = (url.searchParams.get("entity") ?? "").trim();
    if (!entity) throw new BadInput("entity is required");
    const raw = url.searchParams.get("category");
    const category = raw && CATEGORIES.includes(raw as Category) ? (raw as Category) : undefined;
    return json(await profile({ db: koshaDeps().db }, { entity, category }));
  } catch (error) {
    return errorResponse(error);
  }
}
```

Confirm the exported signatures first: `grep -n "export async function recall\|export async function profile" -A4 src/recall.ts src/profile.ts`.

- [ ] **Step 7: Build, typecheck, test, commit**

```bash
cd /home/arjun/code/pi-packages/kosha/web && npx tsc --noEmit && npm run build
cd .. && npm test
git add -A && git commit -m "web: /api/remember, /api/recall, /api/profile behind getUser()"
```

---

## Task 9: Port the graph, delete the viewer

**Files:**
- Create: `web/src/lib/graph.ts`, `web/src/lib/graph.test.ts`, `web/src/app/api/graph/route.ts`
- Delete: `viewer/`, `tests/viewer-graph.test.ts`
- Modify: `src/config.ts` (remove `loadDsn`), `tests/config.test.ts`, `package.json`, `tsconfig.json`,
  `README.md`, `AGENTS.md`, `CONTEXT.md`, `docs/setup.md`

- [ ] **Step 1: Move the builder and its test**

```bash
cd /home/arjun/code/pi-packages/kosha
git mv viewer/graph.js web/src/lib/graph.ts
git mv tests/viewer-graph.test.ts web/src/lib/graph.test.ts
```

- [ ] **Step 2: Make the moved test compile**

In `web/src/lib/graph.test.ts`, change the import to `import { buildGraphData } from "./graph";`.

The file has no imports, so it moves cleanly. It is now TypeScript, so its two parameters need types. Replace the signature and add the exported shapes at the top (the client imports `GraphFilters`):

```ts
export interface GraphEntity { id: string; kind: string; name: string }
export interface GraphMemory {
  id: string; entity_id: string; category: string; content: string; status: string;
  superseded_by: string | null;
  /** Flat columns the SQL also returns. */
  session_id?: string | null; machine?: string | null; cwd?: string | null; model?: string | null; by?: string | null;
}
export interface GraphFilters { entity: string; categories: string[]; activeOnly: boolean }
```

```ts
export function buildGraphData(
  data: { entities?: GraphEntity[]; memories?: GraphMemory[] },
  filters: GraphFilters,
) {
```

The two `const nodes = []` / `const links = []` lines need no annotation — TypeScript's evolving-array inference handles them. `data.entities ?? []` and the `Map` keep working unchanged. Two real errors will surface and both need a real fix, not a cast:

- `KIND_COLORS[entity.kind]` is TS7053 once `kind` is `string` — type `KIND_COLORS` as `Record<string, string>` (the `?? "#8b949e"` fallback stays).
- `GRAPH_SQL` returns `created_at`, which `GraphMemory` above lacks — add `created_at?: string` to it, or the drop happens silently with no type error to warn you.

- [ ] **Step 3: Run the moved test**

```bash
cd web && npx vitest run src/lib/graph.test.ts
```

Expected: PASS — same assertions as before the move.

- [ ] **Step 4: Delete the rest of the viewer and its config**

```bash
cd /home/arjun/code/pi-packages/kosha
git rm -r viewer
grep -n '"viewer"' package.json          # remove the script
grep -n 'viewer' tsconfig.json           # remove the include entry
grep -rn "viewer" AGENTS.md CONTEXT.md README.md docs/ | head
```

Prose mentions that also need editing, in all four files: `AGENTS.md:29` and `:39` (the `viewer/` layout line and `npm run viewer`), `CONTEXT.md:48` (`npm run viewer`, `KOSHA_VIEWER_PORT`), `README.md:62` and `:67`, `docs/setup.md`. `grep -rn loadDsn .` should return only `src/config.ts` and `tests/config.test.ts` by the time Step 5 is done.

- [ ] **Step 5: Remove `loadDsn`**

```bash
npx vitest run tests/config.test.ts
```

Expected: FAIL once the function is gone and its tests remain. Delete the `loadDsn` tests from `tests/config.test.ts`, then delete `loadDsn` from `src/config.ts`. Run `npm run typecheck && npm test` — expect green.

- [ ] **Step 6: Write the graph route**

`web/src/app/api/graph/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";

const GRAPH_SQL = `
  SELECT id, entity_id, category, content, status, superseded_by,
         provenance->>'session_id' AS session_id, provenance->>'machine' AS machine,
         provenance->>'cwd' AS cwd, provenance->>'model' AS model, provenance->>'by' AS by,
         created_at
  FROM memories ORDER BY created_at`;

export async function GET() {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { db } = koshaDeps();
    const [entities, memories] = await Promise.all([
      db.query("SELECT id, kind, name FROM entities ORDER BY name"),
      db.query(GRAPH_SQL),
    ]);
    return json({ entities, memories, generated_at: new Date().toISOString() });
  } catch (error) {
    return errorResponse(error);
  }
}
```

- [ ] **Step 7: Commit**

```bash
cd /home/arjun/code/pi-packages/kosha && npm run typecheck && npm test
git add -A && git commit -m "Port the graph builder into web/, delete viewer/, drop loadDsn"
```

---

## Task 10: `/api/users` — list, add, remove

**Files:**
- Create: `web/src/app/api/users/route.ts`, `web/src/app/api/users/[id]/route.ts`

- [ ] **Step 1: Write the collection route**

`web/src/app/api/users/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";
import { createUser } from "@/lib/users";

export async function GET() {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { rows } = await getPool().query(
      `SELECT id, name, email, entity, "createdAt" AS "createdAt" FROM "user" ORDER BY "createdAt"`,
    );
    return json({ users: rows });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const body = (await request.json()) as { email?: string; name?: string; entity?: string };
    const { cfg } = koshaDeps();
    const user = await createUser(
      getPool(),
      { email: body.email ?? "", name: body.name ?? "", entity: body.entity ?? "" },
      { allowedDomains: cfg.allowedDomains, agentNames: cfg.agentNames },
    );
    return json({ user }, 201);
  } catch (error) {
    return errorResponse(error);
  }
}
```

- [ ] **Step 2: Write the item route**

`web/src/app/api/users/[id]/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const me = await getUser(await headers());
  if (!me) return json({ error: "not signed in" }, 401);
  const { id } = await ctx.params;
  if (id === me.id) return json({ error: "you cannot remove yourself" }, 400);
  try {
    const { rowCount } = await getPool().query(`DELETE FROM "user" WHERE id = $1`, [id]);
    if (!rowCount) return json({ error: "no such user" }, 404);
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
```

Sessions and accounts cascade because Better Auth's generated schema uses `ON DELETE CASCADE`; confirm after Task 6's migration with `psql "$KOSHA_DSN" -c '\\d session'`.

- [ ] **Step 3: Verify by hand against the database (devserver)**

```bash
curl -i $WEB/api/users                       # 401 JSON, not a redirect
curl -i -H "authorization: Bearer $TOKEN" $WEB/api/users
```

Expected: `401 {"error":"not signed in"}` and then a `users` array.

- [ ] **Step 4: Build, test, commit**

```bash
cd /home/arjun/code/pi-packages/kosha/web && npx tsc --noEmit && npm run build
cd .. && git add -A && git commit -m "web: /api/users list, add and remove (remove-self refused)"
```

---

## Task 11: Pages except the graph

**Files:**
- Create: `web/src/app/memories/page.tsx`, `web/src/app/profile/[entity]/page.tsx`,
  `web/src/app/users/page.tsx`, `web/src/app/device/page.tsx`,
  `web/src/components/{shell.tsx,memory-form.tsx,users-admin.tsx,device-form.tsx}`

Before writing any component, read the ui-sdk's own guide, which ships inside the package. The workspace hoists it, so `web/node_modules/@ui-sdk` does not exist:

```bash
sed -n '1,160p' "$(npm root)/@ui-sdk/core/skills/ui-sdk/SKILL.md"
```

It lists the exact component names and props for `0.1.0-beta.25`. Use its `Button`, `Input`, `Textarea`, `Select`, `Dialog`, `Toast`, `Field`. Use shadcn `Card`, `Table`, `Badge` only for layout.

- [ ] **Step 1: Shared shell and sign-in guard**

`web/src/components/shell.tsx`:

```tsx
import Link from "next/link";
import type { CurrentUser } from "@/lib/session";

const links = [
  { href: "/graph", label: "Graph" },
  { href: "/memories", label: "Memories" },
  { href: "/users", label: "People" },
];

export function Shell({ user, children }: { user: CurrentUser; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-6 p-6">
      <header className="flex items-center justify-between gap-4">
        <nav className="flex gap-4 text-sm">
          {links.map((link) => (
            <Link key={link.href} href={link.href} className="hover:underline">
              {link.label}
            </Link>
          ))}
        </nav>
        <span className="text-muted-foreground text-xs">
          {user.name} · {user.entity}
        </span>
      </header>
      <main className="flex-1">{children}</main>
    </div>
  );
}
```

- [ ] **Step 2: `/memories`**

`web/src/app/memories/page.tsx` — server component that guards and renders the form plus a search results table:

```tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { MemoryForm } from "@/components/memory-form";
import { getPool } from "@/lib/pool";
import { getUser } from "@/lib/session";

export default async function Memories({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/memories");
  const { q } = await searchParams;

  return (
    <Shell user={user}>
      <MemoryForm q={q ?? ""} />
    </Shell>
  );
}
```

`web/src/components/memory-form.tsx` stays a client component that calls `/api/recall` and `/api/remember` with `fetch` and renders results in a shadcn `Table`; it owns the search input, the category `Select` from ui-sdk, a `Textarea` for content, and a `Toast` on save. Keep it under 120 lines; if it grows, split the results table into `memory-table.tsx`.

- [ ] **Step 3: `/profile/[entity]`**

```tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { Card } from "@/components/ui/card";
import { profile } from "@kosha/profile";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";

export default async function ProfilePage({ params }: { params: Promise<{ entity: string }> }) {
  const user = await getUser(await headers());
  const { entity } = await params;
  if (!user) redirect(`/?callbackURL=/profile/${encodeURIComponent(entity)}`);
  const result = await profile({ db: koshaDeps().db }, { entity });
  return (
    <Shell user={user}>
      <h1 className="mb-4 text-xl font-semibold">{result.entity}</h1>
      <div className="grid gap-4 md:grid-cols-3">
        {(["fact", "lesson", "howto"] as const).map((category) => (
          <Card key={category} className="p-4">
            <h2 className="mb-2 text-sm font-medium">{category}</h2>
            <ul className="space-y-2 text-sm">
              {result.entries
                .filter((entry) => entry.category === category)
                .map((entry) => (
                  <li key={entry.id}>{entry.content}</li>
                ))}
            </ul>
          </Card>
        ))}
      </div>
    </Shell>
  );
}
```

Confirm `MemoryEntry` exposes `id` and `content` (`grep -n "interface\|id:" src/profile.ts`).

- [ ] **Step 4: `/users`**

Server page guards, reads the list with the same SQL as `/api/users`, and renders `<UsersAdmin initial={users} />`. `users-admin.tsx` posts to `/api/users`, deletes via `/api/users/:id`, and shows `error` text from the response body. It must disable the delete control for the signed-in user's own row rather than relying on the 400.

- [ ] **Step 5: `/device`**

Server page with no sign-in redirect (it is the approval page): read `user_code` from `searchParams`, show it, and render `<DeviceForm code={code} signedIn={Boolean(user)} />`. `device-form.tsx` calls Better Auth's device endpoints:

- Approve: `POST /api/auth/device/approve` with `{ userCode }` (session cookie required).
- Deny: `POST /api/auth/device/deny` with `{ userCode }`.

Both exist in 1.7.30, in the plugin's own chunk — the top-level `dist/*.js` glob does not match and a grep there returns nothing, which would send you chasing a path that is already right:

```bash
R=$(npm root)
ls "$R/better-auth/dist/plugins/device-authorization/"
grep -rn "approve\|deny" "$R/better-auth/dist/plugins/device-authorization/routes.mjs" | head
```

Expected: `routes.mjs` with `/device/approve` and `/device/deny` taking `{ userCode }`. If 1.7.30 differs from that, use what it shows and note it in the commit message.

- [ ] **Step 6: Build and commit**

```bash
cd /home/arjun/code/pi-packages/kosha/web && npx tsc --noEmit && npm run lint && npm run build
cd .. && git add -A && git commit -m "web: memories, profile, users and device pages"
```

---

## Task 12: The graph page

**Files:**
- Create: `web/src/app/graph/page.tsx`, `web/src/components/graph-canvas.tsx`

- [ ] **Step 1: Server page**

```tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { GraphCanvas } from "@/components/graph-canvas";
import { Shell } from "@/components/shell";
import { getUser } from "@/lib/session";

export default async function GraphPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/graph");
  return (
    <Shell user={user}>
      <GraphCanvas />
    </Shell>
  );
}
```

- [ ] **Step 2: Client canvas**

`web/src/components/graph-canvas.tsx` must be `"use client"` and load the library inside an effect, because `3d-force-graph` touches `window` at import time:

```tsx
"use client";

import { useEffect, useRef, useState } from "react";
import { buildGraphData, type GraphFilters } from "@/lib/graph";

export function GraphCanvas() {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters] = useState<GraphFilters>({ entity: "", categories: ["fact", "lesson", "howto"], activeOnly: true });

  useEffect(() => {
    let dispose = () => {};
    (async () => {
      try {
        const response = await fetch("/api/graph");
        if (!response.ok) throw new Error(`graph request failed: ${response.status}`);
        const data = await response.json();
        const { default: ForceGraph3D } = await import("3d-force-graph");
        const graph = new ForceGraph3D(host.current)
          .graphData(buildGraphData(data, filters))
          .nodeLabel((node) => String((node as { label?: string }).label ?? ""))
          .nodeVal((node) => Number((node as { val?: number }).val ?? 1));
        dispose = () => graph._destructor();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => dispose();
  }, [filters]);

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  return <div ref={host} className="h-[70dvh] w-full" />;
}
```

If `_destructor` does not exist in `1.80.3` — check it in the hoisted copy, `grep -rn "_destructor" "$(npm root)/3d-force-graph/dist/*.d.ts"` — call `.graphData({ nodes: [], links: [] })` on cleanup instead.

- [ ] **Step 3: Build, check in a browser, commit**

```bash
npm run build && npm run start &
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/graph   # 307 to / without a session
```

Sign in locally, open `/graph`, confirm nodes render and supersede edges appear.

```bash
git add -A && git commit -m "web: 3D graph page over /api/graph"
```

---

## Task 13: `add-user` script

**Files:**
- Create: `web/scripts/add-user.ts`
- Modify: `web/package.json` (script), root `package.json` (nothing)

- [ ] **Step 1: Write the script**

```ts
import { loadConfig } from "@kosha/config";
import { createUser, DuplicateUserError, UserInputError } from "../src/lib/users";
import { getPool } from "../src/lib/pool";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

// `web/package.json` has no "type": "module", so tsx compiles this as CJS: top-level await is a
// hard error. Everything lives inside main(), and the call is not awaited at top level either.
async function main(): Promise<void> {
  const email = arg("email");
  const name = arg("name");
  const entity = arg("entity");
  if (!email || !name || !entity) {
    console.error('usage: add-user --email x@zosma.ai --name "X Y" --entity x');
    process.exitCode = 2;
    return;
  }

  const cfg = loadConfig(process.cwd(), process.env);
  const pool = getPool();
  try {
    const user = await createUser(
      pool,
      { email, name, entity },
      { allowedDomains: cfg.allowedDomains, agentNames: cfg.agentNames },
    );
    console.log(`created ${user.email} as entity ${user.entity} (${user.id})`);
  } catch (error) {
    if (error instanceof UserInputError || error instanceof DuplicateUserError) {
      console.error(`add-user: ${error.message}`);
      process.exitCode = 1;
    } else {
      throw error;
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
```

- [ ] **Step 2: Wire the script**

In `web/package.json` scripts: `"add-user": "tsx --env-file-if-exists=.env.local scripts/add-user.ts"`.

```bash
cd /home/arjun/code/pi-packages/kosha
npm run add-user -w web -- --email test@zosma.ai --name "Test" --entity test   # expect: created …
npm run add-user -w web -- --email test@zosma.ai --name "Test" --entity test   # expect: exit 1, duplicate
npm run add-user -w web -- --email bad --name "Test" --entity test            # expect: exit 1, bad email
```

Run these against devserver's database, not a laptop. Delete the test row afterwards:
`psql "$KOSHA_DSN" -c "DELETE FROM \\"user\\" WHERE email = 'test@zosma.ai'"`.

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "web: add-user script for the first user"
```

---

## Task 14: Deploy, docs, and phase-1 verification

**Files:**
- Create: `web/README.deploy.md` (or a `## Web` section in the root `README.md`), `CONTEXT.md` (corrected), `docs/setup.md` (corrected)

- [ ] **Step 1: Build and start on devserver**

```bash
ssh zosma@devserver 'cd ~/code/pi-packages/kosha && npm ci && npm run build -w web'
```

- [ ] **Step 2: Environment file**

`/home/zosma/.config/kosha-web.env`, mode `0600`, holding every key from the spec's **Server** block. `KOSHA_GLOBAL_SETTINGS=/dev/null` matters: without it the service user's pi settings leak in.

- [ ] **Step 3: systemd user service**

`~/.config/systemd/user/kosha-web.service`:

```ini
[Unit]
Description=kosha web
After=network-online.target

[Service]
WorkingDirectory=%h/code/pi-packages/kosha/web
EnvironmentFile=%h/.config/kosha-web.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm run start -- -H 127.0.0.1 -p 8791
Restart=always

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload && systemctl --user enable --now kosha-web
loginctl enable-linger zosma
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8791/        # 200
```

- [ ] **Step 4: Publish on the tailnet**

```bash
tailscale serve --bg --https=8791 http://127.0.0.1:8791
tailscale serve status
```

Add the Google redirect URI `https://devserver.tail3ff43a.ts.net:8791/api/auth/callback/google` in the Cloud console, then set **both** `BETTER_AUTH_URL` and `NEXT_PUBLIC_BETTER_AUTH_URL` to `https://devserver.tail3ff43a.ts.net:8791` in the env file — the server reads the first, the client bundle inlines the second at build time, so rebuild (`npm run build -w web`) after changing it, not just restart. Restart the service after any other env change.

`npm run start` does not re-read `.env.local` in production; the systemd `EnvironmentFile` is the only source. A missing `NEXT_PUBLIC_BETTER_AUTH_URL` leaves the client posting to its own origin, which happens to be right here — but it breaks if the tailnet name changes.

- [ ] **Step 5: Fix the docs the spec calls out**

`CONTEXT.md` and `docs/setup.md` currently disagree with the live database (image, port, user, database, password, dimension). Correct them from the running container, not from memory:

```bash
ssh zosma@devserver "docker inspect company-brain-db --format '{{.Config.Image}} {{range \$p, \$c := .NetworkSettings.Ports}}{{\$p}} {{end}}'"
```

Also add the `web/` section to `README.md`: what runs where, how to add a person, and that the extension still talks to Postgres directly until phase 2.

- [ ] **Step 6: Walk the phase-1 manual checklist**

- unknown Google account is refused (`disableSignUp`; the button comes back to `/` with the error, it does not create a row);
- a pre-created user signs in and lands on `/graph`;
- `/memories` opened while signed out returns to `/memories` after sign-in;
- `curl` to `/api/recall` without a token is `401` JSON, never a redirect;
- adding and removing a person on `/users` works, and removing yourself is refused;
- the graph renders and a supersede edge appears for a corrected memory.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "docs: phase-1 deployment, corrected database facts, web section in README"
```

---

## Out of scope (phase 2 and 3)

- The extension's HTTP client, `/kosha-login`, the token store, and deleting its direct `src/db` import.
- Database lockdown: rotating the password, binding the container to `127.0.0.1`, rewriting the setup docs for the new DSN.
- Roles, self-signup, public internet access, live updates.
