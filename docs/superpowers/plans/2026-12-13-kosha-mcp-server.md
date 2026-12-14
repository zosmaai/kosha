# Kosha MCP Server — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kosha becomes an MCP server inside the dashboard (`/api/mcp`) where Better Auth is the OAuth 2.1 authorization server, pi is the client, and the direct-database pi extension is deleted.

**Architecture:** Four new server modules (`mcp-claims`, `mcp-format`, `mcp-tools`, `mcp-resource`), two new pages (`/sign-in`, `/mcp-consent`), two new routes (`/api/mcp`, `/.well-known/oauth-protected-resource/[...resource]`), and four lines in `auth.ts`. Entity identity comes from the access token, never from a tool argument. No client code ships.

**Tech Stack:** Next.js 16, Better Auth 1.7.30 (`jwt`, `mcp`), `@better-auth/oauth-provider` 1.7.30, `@modelcontextprotocol/server` 2.5.0, zod 4, vitest.

**Roadmap:** None. Spec: `docs/superpowers/specs/2026-12-13-kosha-mcp-server-design.md`.

**Phase:** Single-plan implementation (the spec's rollout steps 1–4).

---

## Before you start

Read the spec. It is the source of truth; this plan is its execution order.

Facts that will otherwise cost an hour:

- **Two kosha checkouts.** This machine has `/home/arjun/code/pi-packages/kosha-phase2`. Devserver has `~/code/kosha` and that is the one with the database, the service and the tailnet name. `~/code/pi-packages` on devserver is a different workspace root and must not be used.
- **Deps and lockfile.** Committed `package-lock.json` is stale; `npm ci` fails. Use `npm install`. Adding packages here does not update the lockfile on devserver until that checkout runs `npm install` too (Task 11).
- **The service is a systemd *user* service.** Restart with `systemctl --user restart kosha-web`, never `sudo systemctl`.
- **Env is the only source in production.** `npm run start` ignores `.env.local`. Build with the env file exported; a `NEXT_PUBLIC_*` change needs a rebuild, not a restart.
- **`SCHEMA_MISMATCH`.** Add a plugin without running the CLI migrate and every auth request 500s. A running service caches the failed check, so restart after migrating.
- **zod is already 4.** `better-auth@1.7.30` depends on `zod ^4.6.6`; the MCP SDK wants `^4.2`. One zod, no duplicate-types problem. (`@better-auth/cli@1.4.x` is a separate, older CLI line — Task 11 uses `npx -y auth@1.7.30`.)
- **Branch.** Work on `phase-2/extension-api-mode`. It exists only on this laptop, so it is pushed *after* Tasks 1–10 are committed and *before* Task 11 — pushing when you first read this gives devserver nothing to pull, and Task 11 Step 4 then generates the old schema. Task 11 Step 3 does the push and compares hashes. Nothing merges to `main` until the manual checklist in Task 12 passes.

Every task ends green: `npm run typecheck && npm test` at the repo root, plus `npx tsc --noEmit` inside `web/`.

---

## File structure

| File | Responsibility |
|---|---|
| `web/src/lib/mcp-claims.ts` | **Create.** Token claim ↔ entity. Pure, no imports from `src/`. |
| `web/src/lib/mcp-format.ts` | **Create.** Tool output as text: recall/profile/remember formatting, safe failure lines, `safeRecall`. Pure. |
| `web/src/lib/mcp-resource.ts` | **Create.** Which well-known resource path is ours. Pure. |
| `web/src/lib/mcp-tools.ts` | **Create.** `buildServer()`: four tool registrations, zod schemas, claim lookup, calls into `@kosha/*`. |
| `web/src/app/api/mcp/route.ts` | **Create.** Host/origin guards, `requireMcpAuth`, `createMcpHandler`. |
| `web/src/app/.well-known/oauth-protected-resource/[...resource]/route.ts` | **Create.** RFC 9728 discovery, delegates to `auth.handler`. |
| `web/src/app/sign-in/page.tsx` | **Create.** `loginPage`: Google sign-in that returns to the authorize request. |
| `web/src/app/mcp-consent/page.tsx` | **Create.** `consentPage`: allow/deny, posts to Better Auth's consent endpoint. |
| `web/src/lib/auth.ts` | **Modify.** `jwt()` + `mcp()` plugins, `mcpResource` export. |
| `web/src/app/api/remember/route.ts` | **Modify.** `entity ?? user.entity`. |
| `extensions/kosha.ts`, `tests/extension.test.ts` | **Delete.** Direct-DB path. |
| `package.json` (root) | **Modify.** Drop `pi`, `extensions` from `files`, `@earendil-works/pi-coding-agent`, `typebox`. |
| `docs/setup.md`, `web/README.deploy.md` | **Modify.** Client setup is `pi mcp add`; MCP section for deploy. |

Why this split: `mcp-claims` and `mcp-format` hold every piece of logic worth a test and import nothing from `@kosha/*` at runtime. `mcp-tools` is wiring — a library call with a zod schema — so it is verified by Task 12, not by a unit test that would re-assert the SDK.

---

## Task 1: Install the MCP and OAuth packages

**Files:**
- Modify: `web/package.json`
- Modify: `package.json` (root — the `overrides` entry Step 2 may require)
- Modify: `package-lock.json` (generated)

- [ ] **Step 1: Install, pinned exactly**

```bash
cd /home/arjun/code/pi-packages/kosha-phase2/web
npm install --save-exact @better-auth/mcp@1.7.30 @better-auth/oauth-provider@1.7.30 @modelcontextprotocol/server@2.5.0 zod@4.6.6
```

`@better-auth/oauth-provider` is a dependency of `@better-auth/mcp`, but the plan imports it in no file — it is pinned so the authorization server cannot float to a version kosha did not test.

- [ ] **Step 2: Confirm one zod**

```bash
cd /home/arjun/code/pi-packages/kosha-phase2
npm ls zod
```

Expected: one `zod@4.6.6` at the root of `web`, `deduped` under `better-auth`. If you see two versions, stop and pin `better-auth`'s copy by adding an `overrides` entry — two zod type identities break `registerTool` input types.

As executed: `npm ls zod` found `4.6.6` in `web` plus a hoisted `4.6.7` (`@modelcontextprotocol/server` and `better-auth` both wanting `^4.6`, and `pi-coding-agent`'s tree too), so root `package.json` gained `"overrides": { "zod": "4.6.6" }` and one clean install followed. All ranges accept `4.6.6`; nothing was forced below its declared minimum.

- [ ] **Step 3: Everything still green**

```bash
npm run typecheck && npm test
```

Expected: typecheck clean; root vitest and web vitest all pass. Nothing imports the new packages yet.

- [ ] **Step 4: Commit**

```bash
git add web/package.json package.json package-lock.json
git commit -m "web: add MCP server and OAuth provider packages"
```

---

## Task 2: Token claims ↔ entity

**Files:**
- Create: `web/src/lib/mcp-claims.ts`
- Test: `web/src/lib/mcp-claims.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { ClaimsError, callerFromClaims, entityClaim, rememberTarget } from "./mcp-claims";

describe("entityClaim", () => {
  it("returns the entity", () => {
    expect(entityClaim({ entity: "arjun" })).toBe("arjun");
  });

  it("throws when the user has no entity", () => {
    expect(() => entityClaim({})).toThrow(ClaimsError);
  });

  it("throws on a blank entity", () => {
    expect(() => entityClaim({ entity: "   " })).toThrow(ClaimsError);
  });
});

describe("callerFromClaims", () => {
  it("maps subject and entity", () => {
    expect(callerFromClaims({ sub: "u1", entity: "arjun" })).toEqual({ userId: "u1", entity: "arjun" });
  });

  it("throws when the claims are missing", () => {
    expect(() => callerFromClaims(undefined)).toThrow(ClaimsError);
  });

  it("throws when the subject is missing", () => {
    expect(() => callerFromClaims({ entity: "arjun" })).toThrow(ClaimsError);
  });

  it("throws when the entity is missing", () => {
    expect(() => callerFromClaims({ sub: "u1" })).toThrow(ClaimsError);
  });

  it("carries the email claim", () => {
    expect(callerFromClaims({ sub: "u1", entity: "arjun", email: "arjun@zosma.ai" }).email).toBe("arjun@zosma.ai");
  });
});

describe("rememberTarget", () => {
  it("defaults the subject to the caller", () => {
    expect(rememberTarget({ userId: "u1", entity: "arjun" }, undefined)).toEqual({
      entity: "arjun",
      provenanceBy: "arjun",
    });
  });

  it("keeps a subject distinct from the writer", () => {
    expect(rememberTarget({ userId: "u1", entity: "arjun" }, "pm-agent")).toEqual({
      entity: "pm-agent",
      provenanceBy: "arjun",
    });
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd web && npx vitest run src/lib/mcp-claims.test.ts
```

Expected: FAIL — `Failed to resolve import "./mcp-claims"`.

- [ ] **Step 3: Write the implementation**

```ts
export class ClaimsError extends Error {}

export interface Caller {
  userId: string;
  entity: string;
  /** From the token; absent on a token minted before the claim existed. */
  email?: string;
}

/** The access-token claim that carries whose memory this is. Fails closed. */
export function entityClaim(user: { entity?: unknown }): string {
  if (typeof user.entity !== "string" || user.entity.trim() === "") {
    throw new ClaimsError("user has no entity");
  }
  return user.entity;
}

Callers pass an object literal, never a wide type: `entityClaim({ entity: user.entity })`. Handing it a `User & Record<string, unknown>` fails the weak-type check with `TS2559` — it shares no declared property with `{ entity?: unknown }` — even though the value is present at runtime. `callerFromClaims` below already satisfies this by casting.

/** Reads the verified claims `requireMcpAuth` hands the MCP route. */
export function callerFromClaims(extra: unknown): Caller {
  if (extra === null || typeof extra !== "object") throw new ClaimsError("missing MCP token claims");
  const claims = extra as { sub?: unknown };
  if (typeof claims.sub !== "string" || claims.sub === "") throw new ClaimsError("token has no subject");
  const email = (claims as { email?: unknown }).email;
  return {
    userId: claims.sub,
    entity: entityClaim(claims as { entity?: unknown }),
    ...(typeof email === "string" ? { email } : {}),
  };
}

export interface RememberTarget {
  entity: string;
  provenanceBy: string;
}

/** `entity` is whose memory it is; `by` is always the caller. The whole attribution rule. */
export function rememberTarget(caller: Caller, entity: string | undefined): RememberTarget {
  return { entity: entity ?? caller.entity, provenanceBy: caller.entity };
}
```

- [ ] **Step 4: Run it to verify it passes**

```bash
cd web && npx vitest run src/lib/mcp-claims.test.ts
```

Expected: PASS, 10 tests.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/mcp-claims.ts web/src/lib/mcp-claims.test.ts
git commit -m "web: token claim to entity helpers for MCP"
```

---

## Task 3: Tool output as text, and recall that never throws

The formatting is lifted from `extensions/kosha.ts` so the model sees the same shape it sees today. `safeRecall` is the AGENTS.md invariant “recall never fails a task”, made testable.

**Files:**
- Create: `web/src/lib/mcp-format.ts`
- Test: `web/src/lib/mcp-format.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import type { MemoryHit } from "@kosha/types";
import { failure, formatProfile, formatRecall, formatRemember, safeRecall } from "./mcp-format";
import { BadInput } from "./validate";

const hit = (over: Partial<MemoryHit> = {}): MemoryHit => ({
  id: "m1",
  category: "fact",
  content: "Books close on the 5th.",
  entity: "arjun",
  created_at: "2026-12-01T10:00:00.000Z",
  provenance: {},
  ...over,
});

describe("formatRemember", () => {
  it("reports inserts", () => {
    expect(formatRemember({ action: "inserted", id: "m1" })).toBe("Stored memory m1.");
  });

  it("reports a duplicate without a write", () => {
    expect(formatRemember({ action: "duplicate", id: "m1" })).toBe("Already known (memory m1); nothing stored.");
  });

  it("reports one superseded entry in the singular", () => {
    expect(formatRemember({ action: "superseded", id: "m2", superseded_ids: ["m1"] })).toBe(
      "Stored memory m2 and superseded 1 earlier entry: m1.",
    );
  });

  it("reports several superseded entries in the plural", () => {
    expect(formatRemember({ action: "superseded", id: "m3", superseded_ids: ["m1", "m2"] })).toBe(
      "Stored memory m3 and superseded 2 earlier entries: m1, m2.",
    );
  });
});

describe("formatRecall", () => {
  it("says so when nothing matched", () => {
    expect(formatRecall([])).toBe("No company memory matched.");
  });

  it("renders one line per hit with the session when present", () => {
    const text = formatRecall([
      hit({ provenance: { session_id: "s-1" } }),
      hit({ id: "m2", category: "lesson", entity: "pm-agent", content: "Do not rebase shared branches." }),
    ]);
    expect(text).toBe(
      "2 memories:\n" +
        "- [fact] (arjun, 2026-12-01) Books close on the 5th.\n  session: s-1\n" +
        "- [lesson] (pm-agent, 2026-12-01) Do not rebase shared branches.",
    );
  });
});

describe("formatProfile", () => {
  it("groups by category and marks truncation", () => {
    const text = formatProfile({
      entity: "arjun",
      entries: [
        { id: "m2", category: "howto", content: "Ship via prod batch.", created_at: "2026-12-02T00:00:00.000Z", provenance: {} },
        { id: "m1", category: "fact", content: "Books close on the 5th.", created_at: "2026-12-01T00:00:00.000Z", provenance: {} },
      ],
      truncated: true,
    });
    expect(text).toBe(
      "Profile: arjun\n\n## fact\n- (2026-12-01) Books close on the 5th.\n\n## howto\n- (2026-12-02) Ship via prod batch.\n\n(truncated at 200 entries)",
    );
  });

  it("says so when the entity is unknown", () => {
    expect(formatProfile({ entity: "nobody", entries: [], truncated: false })).toBe("No company memory for nobody.");
  });
});

describe("failure", () => {
  it("echoes our own input errors", () => {
    expect(failure("remember", new BadInput("content is empty"))).toBe("kosha remember: content is empty");
  });

  it("hides internal errors", () => {
    expect(failure("remember", new Error("password authentication failed for user brain"))).toBe(
      "kosha remember: internal error",
    );
  });
});

describe("safeRecall", () => {
  it("returns the hit text", async () => {
    expect(await safeRecall(async () => [hit()])).toContain("Books close on the 5th.");
  });

  it("degrades to text instead of throwing", async () => {
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    expect(await safeRecall(async () => { throw timeout; })).toBe("kosha: recall unavailable (TimeoutError)");
  });
});
```

The `failure` test asserts that a DSN-shaped message is not echoed. `failure` does that by class, not by string matching: our own `BadInput` and `ClaimsError` are safe to show, everything else is logged and replaced — the same rule `web/src/lib/http.ts` already applies to HTTP responses.

- [ ] **Step 2: Run it to verify it fails**

```bash
cd web && npx vitest run src/lib/mcp-format.test.ts
```

Expected: FAIL — `Failed to resolve import "./mcp-format"`.

- [ ] **Step 3: Write the implementation**

```ts
import type { ProfileResult } from "@kosha/profile";
import type { RememberResult } from "@kosha/remember";
import { CATEGORIES, type MemoryHit } from "@kosha/types";
import { ClaimsError } from "./mcp-claims";
import { BadInput } from "./validate";

const reason = (error: unknown) => (error instanceof Error && error.name ? error.name : "error");

/** One line, never a stack trace. */
export function failure(tool: string, error: unknown): string {
  if (error instanceof BadInput || error instanceof ClaimsError) return `kosha ${tool}: ${error.message}`;
  console.error(error);
  return `kosha ${tool}: internal error`;
}

export function formatRemember(result: RememberResult): string {
  if (result.action === "duplicate") return `Already known (memory ${result.id}); nothing stored.`;
  if (result.action === "superseded") {
    const count = result.superseded_ids.length;
    return `Stored memory ${result.id} and superseded ${count} earlier entr${count === 1 ? "y" : "ies"}: ${result.superseded_ids.join(", ")}.`;
  }
  return `Stored memory ${result.id}.`;
}

export function formatRecall(results: MemoryHit[]): string {
  if (results.length === 0) return "No company memory matched.";
  const lines = results.map((hit) => {
    const source = (hit.provenance as { session_id?: string }).session_id;
    const line = `- [${hit.category}] (${hit.entity}, ${hit.created_at.slice(0, 10)}) ${hit.content}`;
    return source ? `${line}\n  session: ${source}` : line;
  });
  return `${results.length} memor${results.length === 1 ? "y" : "ies"}:\n${lines.join("\n")}`;
}

export function formatProfile(result: ProfileResult): string {
  if (result.entries.length === 0) return `No company memory for ${result.entity}.`;
  const lines: string[] = [`Profile: ${result.entity}`];
  for (const category of CATEGORIES) {
    const entries = result.entries.filter((entry) => entry.category === category);
    if (entries.length === 0) continue;
    lines.push(`\n## ${category}`);
    for (const entry of entries) lines.push(`- (${entry.created_at.slice(0, 10)}) ${entry.content}`);
  }
  if (result.truncated) lines.push("\n(truncated at 200 entries)");
  return lines.join("\n");
}

/** Recall never fails a task: any throw degrades to text the model can read. */
export async function safeRecall(run: () => Promise<MemoryHit[]>): Promise<string> {
  try {
    return formatRecall(await run());
  } catch (error) {
    console.error(error);
    return `kosha: recall unavailable (${reason(error)})`;
  }
}
```

- [ ] **Step 4: Run it to verify it passes**

```bash
cd web && npx vitest run src/lib/mcp-format.test.ts
```

Expected: PASS, 12 tests. The `failure` internal-error case prints the error to stderr — that output is expected.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/mcp-format.ts web/src/lib/mcp-format.test.ts
git commit -m "web: MCP tool text formatting and safe recall"
```

---

## Task 4: Add the OAuth plugins to the auth config

**Files:**
- Modify: `web/src/lib/auth.ts` (whole file below)

- [ ] **Step 1: Replace `web/src/lib/auth.ts` with**

```ts
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { bearer, deviceAuthorization, jwt } from "better-auth/plugins";
import { entityClaim } from "./mcp-claims";
import { getPool } from "./pool";

const domains = (process.env.KOSHA_ALLOWED_DOMAINS ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

// `mcp()` refuses a relative resource at import time, and web/src/lib/session.test.ts
// reaches this module through ./session with no env loaded.
const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

/** The MCP endpoint's audience. Tokens minted for anything else are rejected. */
const mcpResource = process.env.MCP_RESOURCE_URL ?? `${baseURL}/api/mcp`;

export const auth = betterAuth({
  baseURL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: getPool(),
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      disableSignUp: true,
      includeGrantedScopes: false,
      prompt: "select_account",
      ...(domains.length === 1 ? { hd: domains[0] } : {}),
    },
  },
  user: {
    additionalFields: {
      entity: { type: "string", required: true, unique: true, input: false },
    },
  },
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
  plugins: [
    bearer(),
    deviceAuthorization({ validateClient: (clientId) => clientId === "kosha-pi" }),
    jwt(),
    mcp({
      resource: mcpResource,
      loginPage: "/sign-in",
      consentPage: "/mcp-consent",
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      // The whole identity story: the token carries the entity, so no tool needs a lookup.
      customAccessTokenClaims: ({ user }) => {
        // Null for client-credentials tokens: fail closed rather than mint a subject-less token.
        if (!user) throw new Error("MCP access requires an authenticated user");
        return { entity: entityClaim({ entity: user.entity }), email: user.email };
      },
    }),
  ],
  onAPIError: { errorURL: "/" },
});

export { mcpResource };
```

`jwt()` is not decorative: `requireMcpAuth` verifies tokens against the JWKS it publishes. `deviceAuthorization()` stays until cleanup; nothing new uses it.

- [ ] **Step 2: Typecheck**

```bash
cd web && npx tsc --noEmit
```

Expected: clean. `user` is `(User & Record<string, unknown>) | null | undefined`, which is why the callback opens with `if (!user) throw` — without it, `user.email` fails under `strict`, and a token gets minted with no subject. Passing `user` itself to `entityClaim` also fails, with `TS2559` at this line: the weak-type check needs a literal, hence `entityClaim({ entity: user.entity })`. Fail-closed survives — the property read is explicit and `undefined` still throws.

- [ ] **Step 3: Build to prove the plugins resolve**

```bash
cd web && npx next build
```

Expected: build succeeds. A module-not-found for `@better-auth/mcp` means Task 1 ran in the wrong directory (the repo root, not `web/`).

- [ ] **Step 4: Commit**

```bash
git add web/src/lib/auth.ts
git commit -m "web: expose kosha as an OAuth resource with entity claims"
```

---

## Task 5: Register the four MCP tools

**Files:**
- Create: `web/src/lib/mcp-tools.ts`

- [ ] **Step 1: Write the module**

```ts
import { McpServer } from "@modelcontextprotocol/server";
import { profile } from "@kosha/profile";
import { recall } from "@kosha/recall";
import { remember } from "@kosha/remember";
import { CATEGORIES, type Category } from "@kosha/types";
import { z } from "zod";
import { koshaDeps } from "./kosha";
import { callerFromClaims, rememberTarget } from "./mcp-claims";
import { failure, formatProfile, formatRemember, safeRecall } from "./mcp-format";
import { parseRemember } from "./validate";

const INSTRUCTIONS = `Kosha is the company's curated memory, shared by people and agents.

Store durable, reusable knowledge only: settled decisions, corrections to how something is done, mistakes not to repeat, and procedures that were fixed. Never store routine progress, greetings, or transient debugging.

Recall before asking a person, and before solving something that may already have been solved and corrected. When you correct earlier knowledge, store the correction — the entry it replaces is superseded automatically. One memory per call, one self-contained sentence.`;

const CATEGORY = z.enum([...CATEGORIES] as [Category, ...Category[]]);
const CATEGORY_DESCRIPTION =
  "fact = durable fact, preference, or how things are done here; " +
  "lesson = a mistake made and what not to do; " +
  "howto = a procedure that was done and corrected, so the next agent does not redo the correction.";

const text = (body: string) => ({ content: [{ type: "text" as const, text: body }] });
const failed = (body: string) => ({ content: [{ type: "text" as const, text: body }], isError: true });

type ToolContext = { http?: { authInfo?: { extra?: unknown } } };

/** Verified claims, or a throw. Never read identity from a tool argument. */
const callerOf = (ctx: unknown) => callerFromClaims((ctx as ToolContext | undefined)?.http?.authInfo?.extra);

function registerTools(server: McpServer): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description: "Which kosha entity this connection writes as. Use it to check the connection.",
      inputSchema: z.object({}),
    },
    async (_args, ctx) => {
      try {
        const caller = callerOf(ctx);
        return text(
          `entity: ${caller.entity}\nemail: ${caller.email ?? "(none)"}\nuser: ${caller.userId}\ntools: whoami, recall, remember, profile`,
        );
      } catch (error) {
        return failed(failure("whoami", error));
      }
    },
  );

  server.registerTool(
    "recall",
    {
      title: "Recall",
      description:
        "Search company memory for knowledge learned anywhere: durable facts, mistakes not to repeat, and procedures that already work. Use it before asking a person and before solving something that may already be solved.",
      inputSchema: z.object({
        query: z.string().min(1).describe("What you want to know. Natural language; specific terms help."),
        entity: z.string().max(200).optional().describe("Only memories belonging to this person or agent."),
        category: CATEGORY.optional().describe(CATEGORY_DESCRIPTION),
        limit: z.number().int().min(1).max(50).optional().describe("Maximum entries. Default 10."),
      }),
    },
    async (args, ctx) => {
      try {
        callerOf(ctx);
        // Config and DB failures are recall failures too: degrade, never fail the task.
        return text(
          await safeRecall(() => {
            const { db, embed } = koshaDeps();
            return recall({ db, embed }, args);
          }),
        );
      } catch (error) {
        return failed(failure("recall", error));
      }
    },
  );

  server.registerTool(
    "remember",
    {
      title: "Remember",
      description:
        "Store one durable piece of knowledge, visible to every agent and person. Remember only what a colleague or future agent would need: durable facts, settled decisions, corrections, mistakes not to repeat, fixed procedures. Do NOT store routine progress, greetings, or transient debugging. Dedupe and supersession are automatic.",
      inputSchema: z.object({
        category: CATEGORY.describe(CATEGORY_DESCRIPTION),
        content: z
          .string()
          .min(1)
          .max(4000)
          .describe(
            "One self-contained sentence, understandable without this conversation. " +
              "Example: 'Accounting closes the books on the 5th; requests after the 3rd slip to next month.'",
          ),
        entity: z
          .string()
          .max(200)
          .optional()
          .describe("Who the memory is about. Defaults to you (the authenticated entity)."),
        kind: z
          .enum(["human", "agent"])
          .optional()
          .describe("Entity kind when creating a new entity. Inferred from configured agent names otherwise."),
        provenance: z
          .object({
            session_id: z.string().max(500).nullable().optional(),
            machine: z.string().max(500).optional(),
            cwd: z.string().max(500).optional(),
            model: z.string().max(500).nullable().optional(),
          })
          .optional()
          .describe("Where the memory came from. Optional; `by` is always set from your identity."),
      }),
    },
    async (args, ctx) => {
      try {
        const caller = callerOf(ctx);
        const input = parseRemember({
          category: args.category,
          content: args.content,
          entity: args.entity,
          kind: args.kind,
          // parseRemember defaults `machine` to "web"; these calls come from an agent.
          provenance: { ...args.provenance, machine: args.provenance?.machine ?? "mcp" },
        });
        const target = rememberTarget(caller, input.entity);
        const result = await remember(
          { ...koshaDeps(), provenance: { ...input.provenance, by: target.provenanceBy } },
          { category: input.category, content: input.content, entity: target.entity, kind: input.kind },
        );
        return text(formatRemember(result));
      } catch (error) {
        return failed(failure("remember", error));
      }
    },
  );

  server.registerTool(
    "profile",
    {
      title: "Profile",
      description:
        "Everything memory holds about one person or agent, grouped by category, newest first. Use it when taking over someone's work or to see what an agent has accumulated.",
      inputSchema: z.object({
        entity: z.string().max(200).describe("Person or agent name."),
        category: CATEGORY.optional().describe(CATEGORY_DESCRIPTION),
      }),
    },
    async (args, ctx) => {
      try {
        callerOf(ctx);
        const { db } = koshaDeps();
        return text(formatProfile(await profile({ db }, args)));
      } catch (error) {
        return failed(failure("profile", error));
      }
    },
  );
}

export function buildServer(): McpServer {
  const server = new McpServer({ name: "kosha", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  registerTools(server);
  return server;
}
```

`instructions` goes in the **second** argument: at `@modelcontextprotocol/server@2.5.0` the constructor is `(serverInfo: Implementation, options?: McpServerOptions)`, and `McpServerOptions` (`= ServerOptions & {...}`) is what carries `instructions?: string`. Putting it in server info is `TS2353`.

Three things this deliberately does **not** do: no `entity` argument sets the caller — `rememberTarget` keeps `by` equal to the caller and is unit-tested in Task 2; `parseRemember` is reused rather than revalidated, so the MCP and HTTP paths cannot drift; `recall` degrades through `safeRecall` for config, database and model failures alike, while a missing token claim is a real error.

- [ ] **Step 2: Typecheck**

```bash
cd web && npx tsc --noEmit
```

Expected: clean. If `z.enum([...CATEGORIES] as ...)` errors, `CATEGORIES` lost its literal types — replace with `z.enum(["fact", "lesson", "howto"])` and note it.

- [ ] **Step 3: Commit**

```bash
git add web/src/lib/mcp-tools.ts
git commit -m "web: kosha MCP tools with entity from token claims"
```

---

## Task 6: The MCP endpoint

**Files:**
- Create: `web/src/app/api/mcp/route.ts`

- [ ] **Step 1: Write the route**

```ts
import { requireMcpAuth } from "@better-auth/mcp";
import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { auth, mcpResource } from "@/lib/auth";
import { buildServer } from "@/lib/mcp-tools";

const allowedHostnames = () => {
  const configured = [process.env.BETTER_AUTH_URL, process.env.MCP_RESOURCE_URL]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map((value) => new URL(value).hostname);
  return [...new Set([...localhostAllowedHostnames(), ...configured])];
};

const mcpHandler = createMcpHandler(() => buildServer());

const protectedHandler = requireMcpAuth(
  auth,
  async (request, claims) => {
    const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const scope = typeof claims.scope === "string" ? claims.scope : "";
    return mcpHandler.fetch(request, {
      authInfo: {
        token,
        clientId: typeof claims.aud === "string" ? claims.aud : "",
        scopes: scope.length > 0 ? scope.split(" ") : [],
        expiresAt: claims.exp,
        extra: claims,
      },
    });
  },
  { resource: mcpResource },
);

export async function POST(request: Request): Promise<Response> {
  const hosts = allowedHostnames();
  const rejected =
    hostHeaderValidationResponse(request, hosts) ??
    originValidationResponse(request, [...localhostAllowedOrigins(), ...hosts]);
  if (rejected) return rejected;
  return protectedHandler(request);
}
```

`extra: claims` is what makes `callerOf(ctx)` work in the tools: the verified claims arrive as `ctx.http.authInfo.extra`.

- [ ] **Step 2: Build**

```bash
cd web && npx next build
```

Expected: build succeeds with `/api/mcp` in the route list.

- [ ] **Step 3: Commit**

```bash
git add web/src/app/api/mcp/route.ts
git commit -m "web: MCP endpoint behind requireMcpAuth"
```

---

## Task 7: RFC 9728 discovery

**Files:**
- Create: `web/src/lib/mcp-resource.ts`
- Test: `web/src/lib/mcp-resource.test.ts`
- Create: `web/src/app/.well-known/oauth-protected-resource/[...resource]/route.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { isMcpResourcePath } from "./mcp-resource";

describe("isMcpResourcePath", () => {
  it("accepts the MCP endpoint", () => {
    expect(isMcpResourcePath(["api", "mcp"])).toBe(true);
  });

  it("rejects anything else", () => {
    expect(isMcpResourcePath(["api", "recall"])).toBe(false);
    expect(isMcpResourcePath([])).toBe(false);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd web && npx vitest run src/lib/mcp-resource.test.ts
```

Expected: FAIL — `Failed to resolve import "./mcp-resource"`.

- [ ] **Step 3: Write the helper and the route**

```ts
export const MCP_PATH = "api/mcp";

/** Only the MCP endpoint advertises protected-resource metadata. */
export function isMcpResourcePath(segments: string[]): boolean {
  return segments.join("/") === MCP_PATH;
}
```

```ts
import { auth } from "@/lib/auth";
import { isMcpResourcePath } from "@/lib/mcp-resource";

type RouteContext = { params: Promise<{ resource: string[] }> };

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const { resource } = await context.params;
  if (!isMcpResourcePath(resource)) return new Response(null, { status: 404 });
  return auth.handler(request);
}
```

- [ ] **Step 4: Run the test**

```bash
cd web && npx vitest run src/lib/mcp-resource.test.ts
```

Expected: PASS, 2 tests.

- [ ] **Step 5: Build**

```bash
cd web && npx next build
```

Expected: succeeds. A route that only answers `GET` is correct here — RFC 9728 metadata is fetched by GET.

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/mcp-resource.ts web/src/lib/mcp-resource.test.ts \
  "web/src/app/.well-known/oauth-protected-resource/[...resource]/route.ts"
git commit -m "web: RFC 9728 protected-resource discovery for the MCP endpoint"
```

---

## Task 8: The sign-in page

The plugin redirects an unauthenticated authorize request to `<loginPage>?<signed authorization params>`. Signing in must return the browser to that same query, or the OAuth request is lost.

**Files:**
- Create: `web/src/app/sign-in/page.tsx`

- [ ] **Step 1: Write the page**

```tsx
"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { SignInButton } from "@/components/sign-in-button";
import { Brand } from "@/components/brand";

function SignInForm() {
  const query = useSearchParams().toString();
  const callbackURL = query.length > 0 ? `/api/auth/oauth2/authorize?${query}` : "/graph";
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 p-8">
      <div className="flex flex-col gap-2">
        <Brand />
        <h1 className="text-xl font-semibold">Sign in to Kosha</h1>
        <p className="text-sm text-muted-foreground">
          An application is asking for access to company memory. Sign in to review the request.
        </p>
      </div>
      <SignInButton callbackURL={callbackURL} />
    </main>
  );
}

export default function SignInPage() {
  return (
    <Suspense>
      <SignInForm />
    </Suspense>
  );
}
```

`Suspense` is required: `useSearchParams` in a client component suspends, and Next 16 fails the build without a boundary.

- [ ] **Step 2: Build**

```bash
cd web && npx next build
```

Expected: build succeeds with `/sign-in` in the route list.

- [ ] **Step 3: Commit**

```bash
git add web/src/app/sign-in/page.tsx
git commit -m "web: sign-in page that returns to the OAuth authorize request"
```

---

## Task 9: The consent page

**Files:**
- Create: `web/src/app/mcp-consent/page.tsx`

- [ ] **Step 1: Write the page**

```tsx
"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@ui-sdk/react/button";

type ConsentResponse = { url?: string; redirectUri?: string };

function ConsentForm() {
  const params = useSearchParams();
  const clientId = params.get("client_id") ?? "";
  const scope = params.get("scope") ?? "";
  const oauthQuery = params.toString();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  const respond = async (accept: boolean) => {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept, scope, oauth_query: oauthQuery }),
      });
      const result = (await response.json()) as ConsentResponse;
      const redirectTo = result.url ?? result.redirectUri;
      if (redirectTo) window.location.href = redirectTo;
      else throw new Error(`consent failed: ${response.status}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Consent request failed");
      setPending(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 p-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">Authorize access</h1>
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{clientId || "An AI assistant"}</span> wants to read and
          write company memory as you.
        </p>
        {scope.length > 0 && (
          <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
            Requested scopes: {scope}
          </p>
        )}
        {error.length > 0 && (
          <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <Button disabled={pending} onClick={() => respond(true)}>
          Allow access
        </Button>
        <Button disabled={pending} onClick={() => respond(false)}>
          Deny
        </Button>
      </div>
    </main>
  );
}

export default function McpConsentPage() {
  return (
    <Suspense>
      <ConsentForm />
    </Suspense>
  );
}
```

`Button` comes from `@ui-sdk/react/button`, whose `ButtonOptions` is `disabled`, `focusableWhenDisabled`, `type`, `pendingAnnouncement`, `debug` — no `size`, no `variant`. Do not add them; both fail `TS2322`.

- [ ] **Step 2: Build**

```bash
cd web && npx next build
```

Expected: build succeeds with `/mcp-consent` in the route list. If `Button` has no `size` or `variant` prop in `@ui-sdk/react/button`, drop those props — the page is a form, not a design showcase.

- [ ] **Step 3: Commit**

```bash
git add web/src/app/mcp-consent/page.tsx
git commit -m "web: MCP consent page"
```

---

## Task 10: Fix the remember route's entity fallback

The dashboard's Remember form posts no `entity`, and the server has no `KOSHA_SELF`, so saving a memory from the web UI is a 500 today.

**Files:**
- Modify: `web/src/app/api/remember/route.ts:14-16`

- [ ] **Step 1: Change the call**

```ts
    const result = await remember(
      { ...koshaDeps(), provenance: { ...body.provenance, by: user.entity } },
      { category: body.category, content: body.content, entity: body.entity ?? user.entity, kind: body.kind },
    );
```

- [ ] **Step 2: Typecheck and test**

```bash
cd web && npx tsc --noEmit && npx vitest run
```

Expected: clean, web tests pass.

- [ ] **Step 3: Commit**

```bash
git add web/src/app/api/remember/route.ts
git commit -m "web: default remember entity to the signed-in user"
```

---

## Applied during implementation (Tasks 1–10)

Written after the code existed and was independently reviewed. The snippets above have been corrected to match the committed code, so a re-run reproduces it without re-deriving anything. Four deviations, each verified against the installed typings rather than assumed:

| Task | Plan originally said | Committed instead | Reason |
|---|---|---|---|
| 1 | pin zod in `web/package.json` | also root `"overrides": { "zod": "4.6.6" }` | a hoisted `4.6.7` gave two zod type identities |
| 4 | `entityClaim(user)` | `entityClaim({ entity: user.entity })` | `TS2559` weak-type check on `User & Record<string, unknown>` |
| 5 | `instructions` in server info | second argument, `McpServerOptions` | `TS2353`; the field lives in the options type at 2.5.0 |
| 9 | `<Button size="lg" variant=…>` | plain `<Button>` | `ButtonOptions` has no `size`/`variant` |

Two gaps the review left open. Neither blocks Task 11, and both cost more to leave than to fix once the deploy is proven:

1. **`customAccessTokenClaims` has no test.** The spec's testing section asks for it — a user with `entity` yields the claim, a user without one throws. `entityClaim` is tested; the callback that wraps it is not, and it is the only thing between a userless grant and a minted token. Fail-closed holds today because `resolveAccessTokenClaims` awaits the callback with no `try`/`catch` and both call sites let the throw abort the response (`@better-auth/oauth-provider` internals) — library behaviour nobody would notice breaking. Smallest fix: move the three lines into `mcp-claims.ts` as `accessTokenClaims(user)` and assert accept/throw there.
2. **`mcp-resource.ts` hardcodes `api/mcp`** while `auth.ts` derives the audience from `MCP_RESOURCE_URL`. Point the env var at another path and the plugin would serve `/.well-known/oauth-protected-resource/<that>` while this route 404s it, so clients lose discovery. Latent: the deploy uses the default. Fix if it ever matters by deriving the path from `mcpResource` instead of the constant.

---

## Task 11: Generate and apply the OAuth schema on devserver

This is the only task that can damage existing data, so it starts with a backup and a schema snapshot, and ends with a diff that is additive and row counts that match.

> **Applied 2026-12-14.** Backup `~/backups/kosha-pre-mcp-2026-12-14.sql.gz` (40 MB, `gzip -t` clean, exactly one completion marker, one `COPY public.memories`). Schema diff 484 added lines, **0 removed** — 8 tables and 13 indexes, all `jwks`/`oauth*`. Counts `10619|1|1` before and identical after. `migrate` applied directly, no `relation "user" already exists`, so the fallback was never needed. Devserver checkout moved `main` → `phase-2/extension-api-mode` at `2f7ca93`; that box has no GitHub SSH key, so it fetched over HTTPS instead and its remote URL was left as it was.

**Files:**
- Modify: database `brain` on devserver (`public` schema)
- Modify: `~/code/kosha` checkout on devserver

- [ ] **Step 1: Back up the database and prove the backup is readable**

```bash
mkdir -p ~/backups
ssh zosma@devserver 'bash -c "set -o pipefail; docker exec company-brain-db pg_dump -U brain brain | gzip -9"' \
  > ~/backups/kosha-pre-mcp-$(date +%F).sql.gz
ls -lh ~/backups/kosha-pre-mcp-*.sql.gz | tail -1
gzip -t ~/backups/kosha-pre-mcp-$(date +%F).sql.gz && echo gzip-ok
zcat ~/backups/kosha-pre-mcp-$(date +%F).sql.gz | tail -5 | grep -q 'dump complete' && echo dump-ok
zcat ~/backups/kosha-pre-mcp-$(date +%F).sql.gz | grep -c '^COPY public.memories'
```

Expected: `gzip-ok`, `dump-ok`, and a `COPY` count of at least 1. `pipefail` is what makes a failed `pg_dump` fail this command instead of shipping a valid gzip of an error message; `dump complete` is `pg_dump`'s own marker, so `dump-ok` means the stream is whole. Use `tail -5`, not `tail -3`: Postgres 18 wraps the dump in `\restrict`/`\unrestrict` with a random token, so the marker is not literally the last line — the same quirk Step 8 filters.

Restore, if it is ever needed:

```bash
zcat ~/backups/kosha-pre-mcp-<date>.sql.gz \
  | ssh zosma@devserver 'docker exec -i company-brain-db psql -U brain -d brain'
```

psql keeps going after an error and exits 0, so read its output rather than trusting the exit code.

- [ ] **Step 2: Record the schema and the row counts to compare against later**

```bash
ssh zosma@devserver 'docker exec company-brain-db pg_dump -U brain -s brain' > ~/backups/kosha-schema-before.sql
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; psql "$KOSHA_DSN" -At -c \
  "select (select count(*) from memories), (select count(*) from entities), (select count(*) from \"user\")"'
```

Expected: a schema-only dump of a few hundred lines, then three numbers, e.g. `1234|8|5`. Write them down; Steps 7 and 8 compare against them.

- [ ] **Step 3: Sync the branch and install**

```bash
git push -u origin phase-2/extension-api-mode
git rev-parse --short HEAD
ssh zosma@devserver 'cd ~/code/kosha && git fetch origin && git checkout phase-2/extension-api-mode && git pull --ff-only'
ssh zosma@devserver 'cd ~/code/kosha && git rev-parse --short HEAD'
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; cd ~/code/kosha && npm install'
```

Expected: `npm install` completes, and both `rev-parse` lines print the same short hash — the one whose `web/src/lib/auth.ts` carries `jwt()` and `mcp()`. Different hashes mean the push came too early: stop, push, pull, compare again. `npm ci` is not used — the committed lockfile is stale by design.

- [ ] **Step 4: Generate the schema without touching the database, and read it**

```bash
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; cd ~/code/kosha/web && \
  npx -y auth@1.7.30 generate --config ./src/lib/auth.ts --output /tmp/kosha-oauth.sql --yes'
ssh zosma@devserver 'cat /tmp/kosha-oauth.sql'
```

Expected: the SQL itself. `generate` prints nothing of its own — the file is the output, and it lives in `/tmp`, so nothing lands in the checkout to delete afterwards. `--yes` is required: without it the CLI prompts, gets no tty, and exits 2.

`auth@1.7.30` is the CLI that already created the phase-1 tables (Task 6 of `docs/superpowers/plans/2026-12-13-kosha-web-phase-1-web-auth-api.md`). Do not substitute `@better-auth/cli@1.4.x`: that is a separate, older line, and its `getMigrations` has not been run against 1.7.30 plugin schemas.

Confirm, in this order:

1. all eight new tables are there — `jwks`, `oauthClient`, `oauthResource`, `oauthClientResource`, `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`, `oauthClientAssertion` — with camelCase column names in double quotes;
2. no `CREATE TABLE` for the tables that already exist — the CLI diffs against the live database, so on a database that has the phase-1 tables the file contains only the eight missing ones, and the old tables appear only as foreign-key targets;
3. `user` still has `entity`, required.

If a table is missing, the plugin is not registered — re-check Task 4 and stop before applying anything. If the statements for tables that already exist are plain `CREATE TABLE` with no `IF NOT EXISTS`, note that before Step 5: applying the whole file will stop on the first existing table.

- [ ] **Step 5: Apply**

```bash
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; cd ~/code/kosha/web && \
  npx -y auth@1.7.30 migrate --config ./src/lib/auth.ts -y'
```

Expected: output naming the created tables. `relation "user" already exists` means the CLI does not diff against the live database: copy `/tmp/kosha-oauth.sql` to devserver, delete the statements for tables that already exist, apply the rest with `psql "$KOSHA_DSN" -f`, and let Step 6 decide whether the set was right.

- [ ] **Step 6: Verify the tables exist**

```bash
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; psql "$KOSHA_DSN" -At -c \
  "select table_name from information_schema.tables where table_schema = '"'"'public'"'"' order by 1"'
```

Expected: **15** tables — the eight new ones (`jwks`, `oauthAccessToken`, `oauthClient`, `oauthClientAssertion`, `oauthClientResource`, `oauthConsent`, `oauthRefreshToken`, `oauthResource`) plus the seven already there: `account`, `deviceCode`, `entities`, `memories`, `session`, `user`, `verification`. There is no `entity_supersessions` table and never was — supersession is the `superseded_at`/`superseded_by` columns on `memories`, and no code references such a table. An earlier draft of this plan listed it; the 2026-12-14 apply confirmed 15.

- [ ] **Step 7: Prove existing data is untouched**

```bash
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; psql "$KOSHA_DSN" -At -c \
  "select (select count(*) from memories), (select count(*) from entities), (select count(*) from \"user\")"'
```

Expected: the exact numbers from Step 2.

- [ ] **Step 8: Prove the schema diff is additive**

```bash
ssh zosma@devserver 'docker exec company-brain-db pg_dump -U brain -s brain' > ~/backups/kosha-schema-after.sql
diff ~/backups/kosha-schema-before.sql ~/backups/kosha-schema-after.sql | grep '^[<>]' | grep -v 'restrict' | head -40
```

Expected: only `>` lines, all of them additions. A `<` line means the migration dropped or rewrote something that was already there — restore from Step 1 before going further. The `restrict` filter exists because Postgres 18's `pg_dump` writes `\restrict`/`\unrestrict` with a random token on every run.

No commit — this task changes devserver, not the repo. If `npm install` rewrote the lockfile there, leave it; lockfile refresh is a separate decision.

---

## Task 12: Deploy and verify end to end

> **Verified 2026-12-14.** Build clean with the service env; 18 routes, including `/.well-known/oauth-protected-resource/[...resource]`, `/api/mcp`, `/mcp-consent` and `/sign-in`. Restart → `active`, `/` → `200` (no `SCHEMA_MISMATCH`). Anonymous `POST /api/mcp` → `401` with `www-authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/api/mcp"`; discovery for `/api/mcp` returns the resource and authorization server, `/api/recall` → `404`. `pi mcp add` → `needs sign-in`; `pi mcp login` → Google → consent → **connected, 4 tools**. The access token carries `entity: arjun`, `sub`, `email` and the MCP audience, so the assumption that `user.entity` survives into the token is proven. `whoami` → `entity: arjun`; `remember` for entity `pm-agent` → `Stored memory 7791cbc0…`; `recall` → that memory first. SQL attribution: `entity = pm-agent`, `by = arjun`. The dashboard `/memories` form saved through the browser as `arjun` — Task 10's fix confirmed live. Model endpoint at port 9 → recall still answers from FTS (see Step 9). `pi mcp logout` → `needs sign-in` while the old bearer token keeps returning `200` until it expires: the one-hour window this design accepts, measured. Signed back in afterwards.
>
> Authorization-server metadata is served by Better Auth at `/api/auth/.well-known/oauth-authorization-server` (and `…/openid-configuration`), not at the site root. pi's client resolves that; a stricter RFC 8414 client that only tries `/.well-known/oauth-authorization-server/api/auth` would 404, so a rewrite there is the place to look if another client cannot connect.

**Files:**
- Modify: `~/code/kosha` build on devserver
- No repo changes

- [ ] **Step 1: Build with the service env**

```bash
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; cd ~/code/kosha && npm install && npm run build -w web'
```

Expected: build succeeds. `NEXT_PUBLIC_BETTER_AUTH_URL` is inlined here — if the env file is not exported around the build, the client bundle points at the wrong origin.

- [ ] **Step 2: Restart and check the service**

```bash
ssh zosma@devserver 'systemctl --user restart kosha-web && sleep 4 && systemctl --user is-active kosha-web'
curl -s -o /dev/null -w '%{http_code}\n' https://devserver.tail3ff43a.ts.net:8791/
```

Expected: `active`, then `200`. A 500 on `/` means `SCHEMA_MISMATCH` — Task 11 did not apply.

- [ ] **Step 3: Prove the endpoint refuses anonymous callers**

```bash
curl -si -X POST https://devserver.tail3ff43a.ts.net:8791/api/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}' \
  | head -12
```

Expected: `HTTP/2 401` and a `www-authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/api/mcp"` header. Any `200` here is a release blocker: it means `requireMcpAuth` is not wrapping the handler. A `403` is a different failure: host validation rejected the request, so check that `tailscale serve` still forwards the `Host` header rather than chasing auth.

- [ ] **Step 4: Prove discovery answers only for `/api/mcp`**

```bash
curl -s https://devserver.tail3ff43a.ts.net:8791/.well-known/oauth-protected-resource/api/mcp | head -c 400; echo
curl -s -o /dev/null -w '%{http_code}\n' https://devserver.tail3ff43a.ts.net:8791/.well-known/oauth-protected-resource/api/recall
```

Expected: JSON naming the authorization server (`"resource":"https://devserver.tail3ff43a.ts.net:8791/api/mcp"`, `"authorization_servers":[...]`), then `404`.

- [ ] **Step 5: Connect pi from this laptop**

```bash
pi mcp add kosha --url https://devserver.tail3ff43a.ts.net:8791/api/mcp
pi mcp login kosha
```

Expected: a browser opens Google sign-in, then the kosha authorize page, then the consent page. Approve. The terminal reports the server connected.

If the browser does not open, `pi mcp login kosha` prints the URL to open. That same paste-the-redirected-URL path is how a headless machine (devserver) signs in.

- [ ] **Step 6: Run the tools through the model**

In a pi session:

```
Use mcp__kosha__whoami, then remember that "Kosha MCP went live on 2026-12-13" as a fact about the entity pm-agent, then recall "kosha mcp".
```

Expected, in order: `entity: <your entity>`; `Stored memory …`; the new memory in the recall output.

- [ ] **Step 7: Verify attribution and the web path**

```bash
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; psql "$KOSHA_DSN" -c \
  "select e.name, m.category, m.content, m.provenance->>'"'"'by'"'"' as by from memories m join entities e on e.id = m.entity_id where m.content like '"'"'Kosha MCP went live%'"'"'"'
```

Expected: `entity = pm-agent`, `by = <your entity>` — the subject is the agent, the writer is the person. Then in the dashboard open `/memories`, write a memory through the form, and confirm it saves (Task 10) instead of returning 500.

- [ ] **Step 8: Prove logout removes the credentials, and record the revocation window**

In pi, run `mcp__kosha__whoami`, then `pi mcp logout kosha`, then `mcp__kosha__whoami` again.

Expected: the first call answers, the second fails with `401` and pi offers to sign in. The credential is gone from the client, which is the only revocation this design has.

Instant revocation is not part of it. Access tokens are stateless JWTs verified against the published JWKS, and `accessTokenExpiresIn` defaults to 3600 seconds, so deleting a session stops the *refresh* while a token already in a client's hands keeps reading and writing for up to an hour. The spec records that window instead of claiming a deleted user is rejected instantly. If an hour is too long, lower `accessTokenExpiresIn` in `auth.ts`: pi refreshes silently, so a shorter access token costs one round trip.

- [ ] **Step 9: Prove recall degrades instead of failing when the model endpoint is down**

```bash
ssh zosma@devserver 'cp ~/.config/kosha-web.env ~/kosha-web.env.bak'
ssh zosma@devserver "sed -i '/^KOSHA_ENDPOINT=/d' ~/.config/kosha-web.env && echo 'KOSHA_ENDPOINT=http://127.0.0.1:9/v1' >> ~/.config/kosha-web.env && grep -c '^KOSHA_ENDPOINT=' ~/.config/kosha-web.env"
ssh zosma@devserver 'systemctl --user restart kosha-web && sleep 4 && systemctl --user is-active kosha-web'
```

Expected: `1`, then `active`. Port 9 is closed, so the embedder call fails fast and llama-swap is never touched.

In pi run `mcp__kosha__recall` for `kosha mcp`.

Expected: `kosha: recall unavailable (TypeError)` — text the model can read. `kosha recall: internal error` instead means `koshaDeps()` is outside the thunk in Task 3, which is the whole point of that task.

Restore:

```bash
ssh zosma@devserver 'mv ~/kosha-web.env.bak ~/.config/kosha-web.env && systemctl --user restart kosha-web && sleep 4 && systemctl --user is-active kosha-web'
```

Expected: `active`, and the same `mcp__kosha__recall` returns memories again.

Nothing is committed in this task.

---

## Task 13: Delete the extension and move the client to MCP

Only after Task 12 passes. The server is live, so no machine is left without kosha for longer than its next `npm update`.

**Files:**
- Delete: `extensions/kosha.ts`, `tests/extension.test.ts`
- Modify: `package.json` (root), `docs/setup.md`, `web/README.deploy.md`, `AGENTS.md`, `README.md`, `CONTEXT.md`

- [ ] **Step 1: Prove nothing else needs the extension's dependencies**

```bash
cd /home/arjun/code/pi-packages/kosha-phase2
grep -rn "pi-coding-agent\|typebox" src scripts tests viewer web/src 2>/dev/null
```

Expected: no matches. Matches mean something else imports them — keep the dependency and only delete the `pi` block.

- [ ] **Step 2: Delete the direct-DB path**

```bash
git rm extensions/kosha.ts tests/extension.test.ts
```

- [ ] **Step 3: Update `package.json`**

Replace the `files` line and delete the `pi` block:

```json
  "workspaces": ["web"],
  "files": ["src", "scripts", "README.md"],
```

Delete these from `devDependencies` and `peerDependencies` (only if Step 1 was empty):

```json
    "@earendil-works/pi-coding-agent": "^1.8.0",
    "typebox": "1.3.27",
```

```json
  "peerDependencies": {
    "@earendil-works/pi-coding-agent": "*",
    "typebox": "*"
  },
```

The whole `peerDependencies` block goes — and with it the comma that followed the `devDependencies` closing brace, or the file stops being valid JSON. Check with `node -e 'require("./package.json")'` after editing.

- [ ] **Step 4: Rewrite the client setup in `docs/setup.md`**

Replace everything from `## 2. Settings on every machine` to the end of the file with this — the old sections 3 (Migrate) and 5 (Seed) fold into Admin, so no second `## 3.` is left behind:

````markdown
## 2. Connect pi to the server

Authentication is OAuth: pi discovers the server, registers itself, and stores
the token. There is no DSN and no model config on the client.

```bash
pi mcp add kosha --url https://devserver.tail3ff43a.ts.net:8791/api/mcp
pi mcp login kosha
```

Sign in with the Google account that holds your kosha user. On a headless
machine, `pi mcp login kosha` prints a URL: open it anywhere, approve, and paste
the redirected URL back.

The tools arrive as `mcp__kosha__remember`, `mcp__kosha__recall`,
`mcp__kosha__profile` and `mcp__kosha__whoami`. `pi mcp logout kosha` removes
the credentials; the next call asks you to sign in again.

## 3. Admin (devserver only)

Schema and backfill still run where the database is reachable, with the service
env: `npm run migrate`, `npm run backfill -- --sessions … --entity …`. These are
not agent paths and are not available on client machines.
````

- [ ] **Step 5: Add the MCP section to `web/README.deploy.md`**

Insert before `## 5. Phase-1 manual checklist`, then renumber that heading to `## 6.` — otherwise one file carries two `## 5.` sections:

````markdown
## 5. MCP server

Agents reach kosha at `/api/mcp`, authenticated by Better Auth as an OAuth 2.1
authorization server. `MCP_RESOURCE_URL` is optional and defaults to
`${BETTER_AUTH_URL}/api/mcp`; set it only if the public URL differs.

Adding the `jwt` and `mcp` plugins required a schema migration
(`npx -y auth@1.7.30 migrate --config ./src/lib/auth.ts -y` in `web/`
with the env loaded). Without it every auth request 500s with `SCHEMA_MISMATCH`,
and a running service caches that failure — restart after migrating.

Point agents at it with `pi mcp add kosha --url https://<host>/api/mcp`, then
`pi mcp login kosha`.

Verify after deploy:

```bash
curl -si -X POST https://<host>/api/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | head -5
```

Expected `401` with a `www-authenticate` header pointing at
`/.well-known/oauth-protected-resource/api/mcp`. A `200` here is a security
regression.
````

- [ ] **Step 6: Fix the files that still point at the extension**

`AGENTS.md` lists it under Layout; `README.md` names it in the architecture list, again in the Web paragraph, and in the tools table; `CONTEXT.md` cites the tool in its backfill line. Replace:

- `AGENTS.md`: replace
  ``- extensions/kosha.ts — the pi extension (tool registration).``
  with
  ``- web/src/lib/mcp-tools.ts — the four MCP tools served at /api/mcp.``
  and the `three tools` line under What this is: replace
  ``one Postgres store, three tools (`kosha_remember`, `kosha_recall`,
  `kosha_profile`). Harness-neutral — pi is the reference client, not the only one.``
  with
  ``one Postgres store, four tools (`whoami`, `recall`, `remember`, `profile`)
  served over MCP. Harness-neutral — pi is the reference client, not the only one.``
- `README.md` architecture item 2: replace
  ``2. **pi extension** (`extensions/kosha.ts`) — registers the three tools.``
  with
  ``2. **MCP server** (`web/src/lib/mcp-tools.ts`) — the four tools, behind OAuth.``
- `README.md` Web paragraph: replace
  ``It shares the same Postgres as the pi extension; the extension still talks to Postgres directly until phase 2, when it moves to the web API.``
  with
  ``It shares the same Postgres as the server library; agents reach kosha through the MCP server at `/api/mcp`, authenticated with OAuth, never with the DSN.``
- `README.md` tools table: replace the `## Tools (pi client)` heading with `## Tools (MCP server)` and the three rows with
  ``| `whoami` | Which entity this connection writes as |``,
  ``| `remember` | Store one memory (deduped and supersession-checked) |``,
  ``| `recall` | Hybrid vector + full-text search over the whole kosha |``,
  ``| `profile` | Everything known about one person or agent |``
- `CONTEXT.md` backfill line: replace
  ``Distils each session through the same write path as `kosha_remember`.``
  with
  ``Distils each session through the same write path as the MCP `remember` tool.``

- [ ] **Step 7: Everything green without the extension**

```bash
cd /home/arjun/code/pi-packages/kosha-phase2
npm run typecheck && npm test
```

Expected: typecheck clean; 12 root test files plus web tests pass; no `extension.test.ts` in the output.

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "kosha: agents use MCP; delete the direct-database extension"
```

---

## Task 14: Roll out to the team

**Files:** none. This is the operational close-out.

- [ ] **Step 1: Tag and publish**

```bash
cd /home/arjun/code/pi-packages/kosha-phase2
git tag v0.2.0 && git push origin phase-2/extension-api-mode --tags
```

Publishing to npm is optional: the dashboard imports `src/` through the workspace, and no client needs the package any more. Publish only if some machine still installs it for `scripts/`.

- [ ] **Step 2: Create each teammate's user in the dashboard first**

Google sign-in only links to a pre-created user (`emailVerified = true`); an unknown account is rejected. An admin (any signed-in user) adds each teammate on the dashboard's `/users` page — email, name, entity. The very first user comes from `npm run add-user -w web -- --email … --name … --entity …` on devserver.

- [ ] **Step 3: Migrate every team machine**

On each machine that ran the extension:

```bash
pi mcp add kosha --url https://devserver.tail3ff43a.ts.net:8791/api/mcp
pi mcp login kosha
```

Then remove the now-dead client config from `~/.pi/agent/settings.json` (the `kosha` key with `dsn`, `endpoint`, `llmModel`, `embeddingModel`, `self`, `agentNames`). Nothing reads it.

- [ ] **Step 4: Confirm nobody writes through the old path**

```bash
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; psql "$KOSHA_DSN" -At -c \
  "select count(*) from memories where created_at > now() - interval '"'"'1 day'"'"' and provenance->>'"'"'by'"'"' is null"'
```

Expected: `0`. Any row without `by` came from the extension. Talk to that machine before closing the database.

- [ ] **Step 5: Backfill each teammate's session history (agent-run)**

Per migrated machine, with the human's explicit consent (sessions are their full work history). The teammate signs in, opens `/setup`, generates an upload token, and their pi agent runs the bootstrap after `pi mcp login kosha` succeeds (spec: `docs/superpowers/specs/2026-12-14-kosha-session-upload.md`). The entity comes from the upload token, never the client. Raw logs are never stored — staging is deleted after the backfill run.

```bash
# from the teammate's machine — the agent runs these after login
KOSHA_UPLOAD_TOKEN=<token from /setup> bash <(curl -fsSL https://devserver.tail3ff43a.ts.net:8791/bootstrap.sh)
# admin, on devserver — backfill, then clean staging
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; cd ~/code/kosha && npm run backfill -- --sessions "$HOME/kosha-staging/<entity>/**/*.jsonl" --entity <entity>'
ssh zosma@devserver 'rm -rf ~/kosha-staging/<entity>'
```

No SSH keys needed on teammate machines — the upload is HTTPS with a per-user token. (Machines that do have SSH access can still use the older `rsync -a ~/.pi/agent/sessions/ zosma@devserver:kosha-staging/<entity>/` path.) The backfill runs from the existing devserver checkout at `~/code/kosha`.

Run only after step 4 passes: backfill writes no `by` provenance, so it would trip the old-path check.

Lockdown itself (closing port 5435 on the tailnet) is the spec's rollout step 5 and stays out of this plan: `docker inspect company-brain-db` has to show a named data volume before the container can be recreated with `-p 127.0.0.1:5435:5432`, and that check belongs in its own change rather than at the tail end of a migration plan.

---

## Self-review notes

- **Spec coverage.** Every spec section maps to a task: packages → 1, identity/claims → 2, formatting + recall-never-fails → 3, auth plugins → 4, tools → 5, endpoint → 6, discovery → 7, `loginPage` → 8, `consentPage` → 9, the remember bug → 10, schema → 11, rollout/verification → 12, extension deletion + docs → 13, rollout to team machines → 14.
- **Not covered, deliberately:** CIMD (spec says skip), a CLI (spec says out of scope), removing `deviceAuthorization()`/`bearer()` (cleanup phase), npm publishing (optional), and the spec's rollout step 5 — the phase-3 port lockdown — which needs the data volume verified before a container is recreated.
- **Spec's unit-test list, mapped.** Claims mapping and "`entity` never defaults from the caller's argument" → Task 2 (`rememberTarget` holds both rules and is pure); tool input validation → `parseRemember`/`validate.test.ts`, reused by Task 5 rather than re-implemented; `recall` degrading to text → Task 3; `.well-known` 404 outside `api/mcp` → Task 7. `mcp-tools.ts` itself is deliberately untested: it imports `./kosha`, which imports `server-only`, so a unit test there would re-assert the SDK.
- **Signature risk:** `hostHeaderValidationResponse`, `originValidationResponse`, `localhostAllowedHostnames`, `createMcpHandler` and `requireMcpAuth` are used exactly as moneta uses them at 1.7.30 / 2.5.0. If the SDK renamed one, `npx tsc --noEmit` catches it in Task 6 — do not guess a replacement, read the installed `d.ts`.
- **Recorded fact correction:** `better-auth@1.7.30` depends on `zod ^4.6.6`, so the plan's single-zod assumption holds and the spec's “Better Auth carries zod 3” line was wrong.
