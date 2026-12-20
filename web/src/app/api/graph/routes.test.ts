import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";

let memoriesSql = "";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/session", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/kosha", () => ({
  koshaDeps: vi.fn(() => ({
    db: {
      query: async (sql: string) => {
        if (sql.includes("row_number")) memoriesSql = sql;
        return [];
      },
    },
  })),
}));

describe("graph API redaction filter (Phase 9 / E3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    memoriesSql = "";
    vi.mocked(getUser).mockResolvedValue({ id: "u1", name: "u", email: "u@x.com", entity: "u" });
  });

  it("excludes [redacted]-superseded rows when active=0", async () => {
    const res = await GET(new Request("http://localhost/api/graph?active=0"));
    expect(res.status).toBe(200);
    expect(memoriesSql).toContain("NOT EXISTS");
    expect(memoriesSql).toContain("[redacted]");
  });

  it("keeps the plain active-only filter when active is not 0", async () => {
    await GET(new Request("http://localhost/api/graph"));
    expect(memoriesSql).toContain("m.status = 'active'");
    expect(memoriesSql).not.toContain("NOT EXISTS");
  });
});