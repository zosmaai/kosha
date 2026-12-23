import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { viewerScope } from "@/lib/access";

let memoriesSql = "";
let memoriesParams: unknown[] = [];

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/session", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/access", () => ({ viewerScope: vi.fn() }));
vi.mock("@/lib/kosha", () => ({
  koshaDeps: vi.fn(() => ({
    db: {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes("row_number")) {
          memoriesSql = sql;
          memoriesParams = params ?? [];
        }
        return [];
      },
    },
  })),
}));

describe("graph API redaction filter (Phase 9 / E3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    memoriesSql = "";
    memoriesParams = [];
    vi.mocked(getUser).mockResolvedValue({ id: "u1", name: "u", email: "u@x.com", entity: "u" });
    vi.mocked(viewerScope).mockResolvedValue({ gated: false, callerEntity: "u", isAdmin: false });
  });

  it("excludes [redacted]-superseded rows when active=0, marker passed as a param", async () => {
    const res = await GET(new Request("http://localhost/api/graph?active=0"));
    expect(res.status).toBe(200);
    expect(memoriesSql).toContain("NOT EXISTS");
    expect(memoriesSql).toContain("s.content = $4");
    expect(memoriesSql).not.toContain("[redacted]"); // never interpolated into SQL
    expect(memoriesParams[3]).toBe("[redacted]");
  });

  it("keeps the plain active-only filter when active is not 0", async () => {
    await GET(new Request("http://localhost/api/graph"));
    expect(memoriesSql).toContain("m.status = 'active'");
    expect(memoriesSql).not.toContain("NOT EXISTS");
    expect(memoriesParams).toHaveLength(3); // no $4 param when the filter is absent
  });

  it("shifts the redaction placeholder when visibility params are present (gated)", async () => {
    vi.mocked(viewerScope).mockResolvedValue({ gated: true, callerEntity: "dev-1", isAdmin: false });
    const res = await GET(new Request("http://localhost/api/graph?active=0"));
    expect(res.status).toBe(200);
    expect(memoriesSql).toContain("e.visibility = 'public' OR e.name = $4 OR $5::boolean");
    expect(memoriesSql).toContain("s.content = $6");
    expect(memoriesParams.slice(3)).toEqual(["dev-1", false, "[redacted]"]);
  });
});
