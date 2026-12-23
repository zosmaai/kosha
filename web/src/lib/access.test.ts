import { describe, expect, it } from "vitest";
import { viewerScope } from "./access";

function fakeDb(rows: { key: string; value: unknown }[] | "throw") {
  return {
    query: async () => {
      if (rows === "throw") throw new Error('relation "settings" does not exist');
      return rows;
    },
  };
}

describe("viewerScope", () => {
  it("gates only when the accessControl row is true; admin comes from the strict env list", async () => {
    process.env.KOSHA_ADMIN_EMAILS = "arjun@zosma.ai";
    try {
      const on = await viewerScope(fakeDb([{ key: "accessControl.enabled", value: true }]) as never, {
        entity: "Dev One",
        email: "dev@zosma.ai",
      });
      expect(on).toEqual({ gated: true, callerEntity: "dev one", isAdmin: false });
      const admin = await viewerScope(fakeDb([{ key: "accessControl.enabled", value: true }]) as never, {
        entity: "arjun",
        email: "arjun@zosma.ai",
      });
      expect(admin.isAdmin).toBe(true);
      const off = await viewerScope(fakeDb([{ key: "accessControl.enabled", value: false }]) as never, {
        entity: "arjun",
        email: "arjun@zosma.ai",
      });
      expect(off.gated).toBe(false);
    } finally {
      delete process.env.KOSHA_ADMIN_EMAILS;
    }
  });

  it("keeps the flag off when the settings table is missing (pre-migration DB)", async () => {
    const scope = await viewerScope(fakeDb("throw") as never, { entity: "arjun", email: "arjun@zosma.ai" });
    expect(scope.gated).toBe(false);
  });
});
