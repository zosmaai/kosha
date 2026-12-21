import { describe, expect, it } from "vitest";
import { withRetry } from "../scripts/bench-scale";

describe("withRetry", () => {
  it("retries transient failures and resolves on success", async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("ETIMEDOUT");
        return "ok";
      },
      3,
      1,
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
  });

  it("throws after exhausting attempts", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw new Error("down");
        },
        2,
        1,
      ),
    ).rejects.toThrow("down");
    expect(calls).toBe(2);
  });
});
