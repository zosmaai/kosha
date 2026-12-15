# Connect Docs + Setup Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Delete the legacy pi-only bootstrap upload path, document connector env vars and backfill flags, show a recommended connector install with per-harness tabs on /setup after token creation, and replace the mobile header nav with a collapsible side drawer.

**Architecture:** Pure-function command text in `web/src/lib/connect-commands.ts` (testable in the existing node-env vitest setup) rendered by `setup-panel.tsx` through `@ui-sdk/react/tabs`; `shell.tsx` mobile nav becomes a controlled `@ui-sdk/react/drawer`. Docs updated in `docs/setup.md` and `CONTEXT.md`. No new npm dependencies.

**Tech Stack:** Next.js 16 (App Router, RSC), React 19, Tailwind 4, `@ui-sdk/react` 0.1.0-beta.25 (project's shadcn-style library; primitives are unstyled — style with Tailwind), vitest 4 (node environment).

**Roadmap:** None

**Phase:** Single-plan implementation

**Worktree:** `/home/arjun/code/pi-packages/kosha-connect-docs`, branch `feat/connect-docs` (off main @ 52dbd5b). Run all commands there. Dependencies are already installed (`npm install` done at the worktree root; this is an npm-workspaces monorepo — root `node_modules` holds `@ui-sdk/*`).

**Spec:** `docs/superpowers/specs/2026-12-15-connect-docs-setup-design.md`

---

### Task 1: connect-commands lib (TDD)

**Files:**
- Create: `web/src/lib/connect-commands.ts`
- Test: `web/src/lib/connect-commands.test.ts`

- [ ] **Step 1: Write the failing test**

Create `web/src/lib/connect-commands.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { harnessCommands, installCommand } from "./connect-commands";

describe("installCommand", () => {
  it("interpolates the token into the installer env", () => {
    expect(installCommand("tok123")).toBe("KOSHA_UPLOAD_TOKEN=tok123 bash connectors/install.sh");
  });
});

describe("harnessCommands", () => {
  it("mirrors runbook §1 for pi, claude code and opencode", () => {
    expect(harnessCommands()).toEqual([
      { id: "pi", label: "pi", command: "pi install <repo>/connectors/pi" },
      {
        id: "claude",
        label: "claude code",
        command: "claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync",
      },
      {
        id: "opencode",
        label: "opencode",
        command: "cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts",
      },
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w web -- connect-commands`
Expected: FAIL — `Cannot find module './connect-commands'`

- [ ] **Step 3: Write minimal implementation**

Create `web/src/lib/connect-commands.ts`:

```ts
export interface HarnessCommand {
  id: string;
  label: string;
  command: string;
}

/** Recommended install line; mirrors docs/connectors-runbook.md §1. */
export function installCommand(token: string): string {
  return `KOSHA_UPLOAD_TOKEN=${token} bash connectors/install.sh`;
}

/** Per-harness adapter commands; mirrors docs/connectors-runbook.md §1. */
export function harnessCommands(): HarnessCommand[] {
  return [
    { id: "pi", label: "pi", command: "pi install <repo>/connectors/pi" },
    {
      id: "claude",
      label: "claude code",
      command: "claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync",
    },
    {
      id: "opencode",
      label: "opencode",
      command: "cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts",
    },
  ];
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -w web -- connect-commands`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/connect-commands.ts web/src/lib/connect-commands.test.ts
git commit -m "feat(web): connect-commands lib — runbook §1 install lines as testable pure functions"
```

---

### Task 2: setup panel — recommended connector block with harness tabs

**Files:**
- Modify: `web/src/components/setup-panel.tsx`
- Modify: `web/src/app/setup/page.tsx` (drop the now-unused `hostUrl` prop)

- [ ] **Step 1: Update imports and props**

In `web/src/components/setup-panel.tsx`:

Add imports:

```tsx
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { harnessCommands, installCommand } from "@/lib/connect-commands";
```

Delete the `bootstrapCmd` line (`const bootstrapCmd = ...`). Add a module-level constant after the `TokenMeta` interface:

```tsx
const HARNESS_COMMANDS = harnessCommands();
```

Change the component signature from `{ mcpUrl, hostUrl }: { mcpUrl: string; hostUrl: string }` to `{ mcpUrl }: { mcpUrl: string }`.

In `web/src/app/setup/page.tsx`, change `<SetupPanel mcpUrl={`${hostUrl}/api/mcp`} hostUrl={hostUrl} />` to `<SetupPanel mcpUrl={`${hostUrl}/api/mcp`} />`. (`hostUrl` is still used for `mcpUrl` and `PageHeader` stays as-is.)

- [ ] **Step 2: Replace section 2 body**

Replace the section-2 intro `<p>` text with:

```tsx
<p className="text-[13px] leading-relaxed text-muted-foreground">
  Generates an upload token. The kosha sync engine then backs up your pi, claude code
  and opencode sessions and pushes them to the server. Your agent can run this for you
  after the login above succeeds. The token is shown once and can be revoked.
</p>
```

Replace the `{freshToken ? (<pre ...bootstrap line...>) : null}` block **and** the following `<p>Or without a token...</p>` paragraph with:

```tsx
{freshToken ? (
  <div className="flex flex-col gap-2">
    <p className="text-[13px] leading-relaxed text-muted-foreground">
      Recommended — from a clone of the kosha repo, this installs the sync engine and
      kicks off a full backup of everything already on disk:
    </p>
    <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-[12px] leading-relaxed">
      {installCommand(freshToken)}
    </pre>
    <p className="text-[13px] leading-relaxed text-muted-foreground">
      Then install the adapter for each harness you use:
    </p>
    <Tabs defaultValue="pi">
      <TabsList aria-label="Harness" className="flex gap-1">
        {HARNESS_COMMANDS.map((h) => (
          <TabsTab key={h.id} value={h.id} className="rounded-md px-2.5 py-1 text-[12px]">
            {h.label}
          </TabsTab>
        ))}
      </TabsList>
      {HARNESS_COMMANDS.map((h) => (
        <TabsPanel key={h.id} value={h.id}>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-[12px] leading-relaxed">
            {h.command}
          </pre>
        </TabsPanel>
      ))}
    </Tabs>
  </div>
) : null}
```

Leave the token list, buttons, and error paragraph untouched.

- [ ] **Step 3: Update the shell nav hint**

In `web/src/components/shell.tsx`, change the setup nav item hint from `"MCP and bootstrap"` to `"MCP and session upload"`.

- [ ] **Step 4: Verify typecheck + tests + build**

Run: `npm run typecheck` → Expected: clean.
Run: `npm test -w web` → Expected: all pass, 53 tests (51 existing + 2 from Task 1).
Run: `npm run build -w web` → Expected: build succeeds.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/setup-panel.tsx web/src/app/setup/page.tsx web/src/components/shell.tsx
git commit -m "feat(web): /setup shows recommended connector install with per-harness tabs"
```

---

### Task 3: delete the legacy bootstrap path

**Files:**
- Delete: `web/src/app/bootstrap.sh/route.ts` (and the now-empty `web/src/app/bootstrap.sh/` directory)
- Delete: `web/src/lib/bootstrap-script.ts`

- [ ] **Step 1: Confirm no remaining references**

Run: `grep -rn "bootstrap" web/src/`
Expected: matches only in the two files being deleted next — `web/src/app/bootstrap.sh/route.ts` (imports `bootstrapScript`) and `web/src/lib/bootstrap-script.ts` (defines it). Task 2 already removed the refs from `setup-panel.tsx` and `shell.tsx`; any other hit means something was missed.

- [ ] **Step 2: Delete the files**

```bash
git rm -r web/src/app/bootstrap.sh web/src/lib/bootstrap-script.ts
```

- [ ] **Step 3: Verify typecheck + tests + build**

Run: `npm run typecheck && npm test -w web && npm run build -w web`
Expected: all green.

- [ ] **Step 4: Commit**

```bash
git commit -m "refactor(web): remove legacy pi-only bootstrap upload path — connectors supersede it"
```

Note: `/api/upload-sessions` stays (the connector engine posts to the same endpoint), and `scripts/nightly-sweep.sh` keeps its legacy flat-dir handling for existing server data.

---

### Task 4: mobile side-nav drawer

**Files:**
- Modify: `web/src/components/shell.tsx`

- [ ] **Step 1: Extract shared pieces**

In `web/src/components/shell.tsx`:

Add imports:

```tsx
import { useState } from "react";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { Menu } from "lucide-react";
```

Extract the desktop aside's `<nav>` map into a module-level component (used by both the aside and the drawer):

```tsx
function NavList({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col">
      {nav.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            onClick={onNavigate}
            className={cn(
              "group relative flex flex-col gap-0.5 rounded-md px-2.5 py-2 transition-colors",
              active
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-sidebar-foreground/55 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
            )}
          >
            <span
              className={cn(
                "absolute top-1/2 -left-3 h-5 w-[2px] -translate-y-1/2 rounded-full bg-sidebar-primary transition-opacity",
                active ? "opacity-100" : "opacity-0",
              )}
            />
            <span className={cn("text-[13px]", active && "font-medium")}>{item.label}</span>
            <span className="text-[10.5px] text-sidebar-foreground/30">{item.hint}</span>
          </Link>
        );
      })}
    </nav>
  );
}
```

Extract the desktop aside's user block into:

```tsx
function UserBlock({ user, initials }: { user: CurrentUser; initials: string }) {
  return (
    <div className="border-t border-sidebar-border pt-3">
      <div className="flex items-center gap-2.5 px-1.5 py-1">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sidebar-primary/12 text-[10.5px] font-medium tracking-wide text-sidebar-primary ring-1 ring-sidebar-primary/25">
          {initials}
        </span>
        <span className="min-w-0 leading-tight">
          <span className="block truncate text-[12px] font-medium">{user.name || user.email}</span>
          <span className="mt-0.5 block truncate text-[10.5px] text-sidebar-foreground/35">
            {user.entity}
          </span>
        </span>
      </div>
    </div>
  );
}
```

Use `<NavList pathname={pathname} />` in the desktop aside (keep the "Workspace" label above it) and `<UserBlock user={user} initials={initials} />` in the aside footer.

- [ ] **Step 2: Replace the mobile header strip**

Replace the whole `<div className="flex items-center gap-4 overflow-x-auto border-b border-sidebar-border bg-sidebar px-4 py-2.5 md:hidden">…</div>` block with a controlled drawer. Add `const [navOpen, setNavOpen] = useState(false);` inside `Shell`:

```tsx
<div className="flex items-center gap-3 border-b border-sidebar-border bg-sidebar px-4 py-2.5 md:hidden">
  <Drawer side="start" open={navOpen} onOpenChange={setNavOpen}>
    <DrawerTrigger
      aria-label="Open navigation"
      className="rounded-md p-1.5 text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
    >
      <Menu className="size-4" aria-hidden="true" />
    </DrawerTrigger>
    <DrawerBackdrop className="bg-black/40" />
    <DrawerContent className="flex h-dvh w-[232px] flex-col justify-between overflow-y-auto border-r border-sidebar-border bg-sidebar px-3 py-5">
      <DrawerTitle className="sr-only">Navigation</DrawerTitle>
      <div>
        <Link href="/graph" className="block px-2 pt-1" onClick={() => setNavOpen(false)}>
          <Brand dark />
        </Link>
        <p className="mt-8 mb-1.5 px-2.5 text-[9px] font-medium tracking-[0.24em] text-sidebar-foreground/35 uppercase">
          Workspace
        </p>
        <NavList pathname={pathname} onNavigate={() => setNavOpen(false)} />
      </div>
      <UserBlock user={user} initials={initials} />
    </DrawerContent>
  </Drawer>
  <Link href="/graph" className="shrink-0">
    <Brand dark />
  </Link>
</div>
```

Notes: `Drawer` is controlled via `open`/`onOpenChange` (`DialogSharedOptions`), `side="start"` slides in from the left, and every nav link closes the drawer via `onNavigate`. Primitives are unstyled — the Tailwind classes above mirror the desktop aside; if the drawer's own sizing conflicts with `w-[232px] h-dvh`, adjust the classes on `DrawerContent` only (keep behavior classes).

- [ ] **Step 3: Verify typecheck + tests + build**

Run: `npm run typecheck && npm test -w web && npm run build -w web`
Expected: all green.

- [ ] **Step 4: Optional visual check**

Run: `npm run dev -w web`, open `/setup` (or any page) in a narrow viewport (< 768px): menu button opens the side drawer, links navigate and close it, Escape/backdrop closes it. Skip if no browser is available; note it in the PR.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/shell.tsx
git commit -m "feat(web): mobile nav — collapsible side drawer instead of header strip"
```

---

### Task 5: docs — setup.md + CONTEXT.md

**Files:**
- Modify: `docs/setup.md` (append new section 4)
- Modify: `CONTEXT.md` (new Connectors section; update Backfill)

- [ ] **Step 1: Add section 4 to `docs/setup.md`**

Append after the existing section 3:

````markdown
## 4. Session connectors (teammates)

The connectors back up and sync your agent session transcripts (pi, claude code,
opencode) to the server. Engine: `connectors/sync.mjs`; installer:
`connectors/install.sh`. Ops detail lives in `docs/connectors-runbook.md`.

1. Get an upload token on the dashboard `/setup` page (Connect).
2. From a clone of the repo, run:

   ```bash
   bash connectors/install.sh
   ```

   It writes `~/.config/kosha/sync.json` (0600), copies the engine, and kicks a
   detached full backup of everything already on disk.
3. Install the per-harness adapters (the installer prints these lines too):
   - **pi:** `pi install <repo>/connectors/pi`
   - **claude code:** `claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync`
   - **opencode:** `cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts`

Env vars:

| Var | Where | Meaning |
|---|---|---|
| `KOSHA_URL` | client | Server base URL. Installer default `https://devserver.tail3ff43a.ts.net:8791`; persisted as `koshaUrl` in `~/.config/kosha/sync.json`. |
| `KOSHA_UPLOAD_TOKEN` | client | Upload token from `/setup`. The installer reads it from the env or prompts on a tty. |
| `KOSHA_SYNC_HOME` | client | Engine state root (test hook); defaults to the home directory. |
| `KOSHA_SYNC_DRY_RUN` | client | Print instead of upload (test hook). |
| `KOSHA_SYNC_DUMP` | client | Write the tarball to this path (test hook). |
| `KOSHA_STAGING_DIR` | server | Nightly-sweep staging root; defaults `~/kosha-staging`. |

Backfill flags for connector staging: `--format pi|claude|opencode` (default
`pi`; the nightly sweep routes each `<entity>/<harness>/` dir to the matching
format) and `--cleanup` (unlink files recorded as processed; files whose
distillation failed stay and retry on the next run).
````

- [ ] **Step 2: Update `CONTEXT.md`**

Insert a new section after "## Configuration":

```markdown
## Connectors

- Engine `connectors/sync.mjs` + installer `connectors/install.sh`; config
  `~/.config/kosha/sync.json` (0600: `koshaUrl` + `token`). Uploads to
  `POST /api/upload-sessions`, which stages under `<entity>/<harness>/`.
- Client env: `KOSHA_URL`, `KOSHA_UPLOAD_TOKEN`. Engine test hooks:
  `KOSHA_SYNC_HOME`, `KOSHA_SYNC_DRY_RUN`, `KOSHA_SYNC_DUMP`.
- Server env: `KOSHA_STAGING_DIR` (nightly-sweep root, default `~/kosha-staging`).
- Runbook: `docs/connectors-runbook.md`. Install lines: runbook §1 / dashboard /setup.
```

In "## Backfill", replace the Source and Run bullets with:

```markdown
- Source: agent session transcripts — pi `~/.pi/agent/sessions/**/*.jsonl`,
  claude `~/.claude/projects`, opencode via its plugin / staging dirs.
  `--format pi|claude|opencode` (default `pi`) picks the parser.
- Run: `npm run backfill -- --sessions '<glob>' --entity <name> [--dry-run]
  [--format pi|claude|opencode] [--cleanup]`. Distils each session through the
  same write path as the MCP `remember` tool. `--cleanup` unlinks files recorded
  as processed; failed distillations stay and retry.
```

- [ ] **Step 3: Commit**

```bash
git add docs/setup.md CONTEXT.md
git commit -m "docs: connector env vars, backfill flags, install lines in setup.md + CONTEXT.md"
```

---

### Task 6: full gates, push, PR

- [ ] **Step 1: Run every gate**

```bash
npm test && npm run typecheck && npm run build -w web
```

Expected: root vitest + web vitest green, typecheck clean, web build succeeds.

- [ ] **Step 2: Push and open the PR**

```bash
git push -u origin feat/connect-docs
gh pr create --base main --title "Connect docs + /setup connector install + mobile side nav" --body "$(cat <<'EOF'
## What

- Deletes the legacy pi-only `bootstrap.sh` upload path (route + lib). `/api/upload-sessions` stays — the connector engine posts to the same endpoint — and the nightly sweep keeps its legacy flat-dir handling for existing server data.
- `/setup` after token creation: recommended `install.sh` line (token inline) + per-harness tabs (pi / claude code / opencode) mirroring runbook §1. Command text lives in `web/src/lib/connect-commands.ts` (pure, tested).
- Mobile nav: header strip replaced by a collapsible `@ui-sdk/react` drawer (controlled, closes on link click). Desktop sidebar unchanged.
- Docs: connector env vars (`KOSHA_URL`, `KOSHA_UPLOAD_TOKEN`, `KOSHA_SYNC_*`, `KOSHA_STAGING_DIR`) and backfill `--format`/`--cleanup` in `docs/setup.md` §4 + `CONTEXT.md`.

## Tests

- New: `web/src/lib/connect-commands.test.ts` (install line + runbook §1 commands).
- Panel/drawer are unstyled-primitive UI with no DOM test setup in this repo; adding testing-library/jsdom was out of scope per the handoff. Verified via typecheck + web build; visual check noted below if skipped.

Spec: `docs/superpowers/specs/2026-12-15-connect-docs-setup-design.md` · Plan: `docs/superpowers/plans/2026-12-15-connect-docs-setup.md`
EOF
)"
```

- [ ] **Step 3: Report the PR URL**

---

## Self-review notes

- Spec coverage: legacy deletion → Task 3; panel tabs + recommended connector → Tasks 1–2; mobile drawer → Task 4; docs env vars + flags → Task 5; gates + PR → Task 6.
- `installCommand`/`harnessCommands` names and the `HarnessCommand` shape are identical across Tasks 1–2.
- No placeholders; every code step carries full code.
