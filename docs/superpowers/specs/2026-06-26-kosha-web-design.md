# Kosha Web — Design Spec

**Date:** 2026-06-26
**Status:** Approved
**Scope:** Replace the vanilla viewer with a Next.js web app for team access to kosha.

## Problem

Kosha is currently a pi extension that connects directly to Postgres via a shared DSN. Sharing DB credentials with every team member is insecure and hard to manage. We need a web interface where:

- Team members authenticate via Google OAuth (restricted to pre-created users)
- The DB credentials stay server-side
- The pi extension can optionally call the API instead of connecting to Postgres directly
- All access is over Tailscale (no public exposure)

## Stack

- **Next.js 15** (App Router, React 19)
- **Tailwind CSS v4**
- **shadcn/ui** — pre-styled components
- **Better Auth** — Google OAuth, session management, user management
- **Postgres** — same kosha DB on devserver (`100.98.23.124:5435`)
- **3d-force-graph** — port the existing viewer's graph rendering

## Architecture

### Authentication

- Better Auth with Google OAuth provider
- Restrict sign-in to users already in the `user` table (whitelist by email)
- All users get `admin` role for now (no RBAC yet)
- Sessions stored in Postgres via Better Auth

### Database

Same Postgres instance as kosha. Better Auth adds its tables (`user`, `session`, `account`, `verification`) alongside kosha tables (`memories`, `entities`). No schema conflicts — different table names.

The kosha DSN stays in server-side config only. Never exposed to clients.

### Pages

| Route | Purpose |
|-------|---------|
| `/` | Login page — Google sign-in button |
| `/graph` | 3D memory graph (port of existing viewer) |
| `/memories` | Browse/search memories — table with filters |
| `/profile/[entity]` | View a person's or agent's profile |

All pages except `/` require authentication (redirect to `/` if no session).

### API Routes (auth-gated)

| Method | Route | Purpose |
|--------|-------|---------|
| `POST` | `/api/remember` | Store a memory |
| `GET` | `/api/recall?q=...` | Search memories |
| `GET` | `/api/profile?entity=...` | Get entity profile |
| `GET` | `/api/graph` | Graph data (entities + memories) |

All API routes validate the Better Auth session. Unauthenticated requests get 401.

### Pi Extension Integration

The pi extension (`extensions/kosha.ts`) currently connects directly to Postgres. Two options for team members:

1. **Direct DB access** — each person gets their own Postgres role (current approach, shared creds). Simple but less secure.
2. **API mode** — extension calls `http://devserver:3000/api/...` over Tailscale. Auth via API key or session token. Cleaner separation.

For now, option 1 (direct DB) is fine for the small team on Tailscale. Option 2 can be added later if needed.

### Deployment

- Build and run on devserver
- Node process (or Docker container) listening on a port (e.g., 3000)
- Accessible via Tailscale: `http://devserver:3000` or `http://100.98.23.124:3000`
- No public exposure — Tailscale only

### User Management

- Users are pre-created in the database (manually via SQL or a simple admin script)
- Only users in the `user` table can sign in via Google OAuth
- No self-signup
- To add a user: insert a row in the `user` table with their email

## Data Flow

```
Team member's browser
  → Tailscale network
  → Next.js app on devserver:3000
  → Better Auth validates session
  → API route queries Postgres (kosha DSN, server-side only)
  → Response rendered in browser
```

```
Pi extension (on team member's machine)
  → Tailscale network
  → Next.js API on devserver:3000/api/...
  → Better Auth validates (API key or session)
  → Query Postgres
  → Response returned to extension
```

## Out of Scope (for now)

- Per-entity scoping (all users see all memories)
- RBAC beyond `admin`
- Self-signup
- Public internet access
- Mobile-responsive design (desktop-first is fine)
- Real-time updates (polling or refresh is fine)

## File Structure

```
kosha/
  web/                    # New Next.js app
    app/
      layout.tsx
      page.tsx            # Login
      graph/page.tsx
      memories/page.tsx
      profile/[entity]/page.tsx
      api/
        remember/route.ts
        recall/route.ts
        profile/route.ts
        graph/route.ts
        auth/[...all]/route.ts   # Better Auth handler
    components/           # shadcn/ui components
    lib/
      auth.ts             # Better Auth config
      db.ts               # Postgres connection (kosha + auth tables)
      kosha.ts            # Re-export kosha src modules for API routes
    public/
    package.json
    tsconfig.json
    tailwind.config.ts
```

## Environment Variables

```bash
# Server-side only
KOSHA_DSN=postgres://brain:brain@100.98.23.124:5435/brain
BETTER_AUTH_SECRET=<random-secret>
GOOGLE_CLIENT_ID=<from-google-console>
GOOGLE_CLIENT_SECRET=<from-google-console>
BETTER_AUTH_URL=http://devserver:3000  # or Tailscale hostname

# Client-side (exposed)
NEXT_PUBLIC_APP_URL=http://devserver:3000
```

## Success Criteria

1. Team member signs in with Google, sees the graph and memory list
2. Unauthorized users (not in `user` table) are rejected
3. API routes work over Tailscale from pi extension
4. DB credentials never leave the server
5. Existing kosha tools (`remember`, `recall`, `profile`) still work via extension