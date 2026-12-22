import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/agent-auth", () => ({ requireAgent: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ runtimeDeps: vi.fn(() => ({ db: {} })) }));
vi.mock("@kosha/capture-queue", () => ({ enqueueCapture: vi.fn(async () => "q1") }));

const { requireAgent } = await import("@/lib/agent-auth");
const { enqueueCapture } = await import("@kosha/capture-queue");

const post = (body: unknown) =>
  new Request("http://localhost/api/capture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const valid = {
  turns: [{ role: "user", text: "books close on the 5th" }, { role: "assistant", text: "noted" }],
  provenance: { session_id: "s1", machine: "capture-metrics" },
};

describe("POST /api/capture (async)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rejects unauthenticated callers with 401", async () => {
    vi.mocked(requireAgent).mockResolvedValue(null);
    expect((await POST(post(valid))).status).toBe(401);
  });

  it("enqueues and returns 202 with the queue id", async () => {
    vi.mocked(requireAgent).mockResolvedValue({ entity: "arjun" } as never);
    const res = await POST(post(valid));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ queued: "q1" });
    expect(enqueueCapture).toHaveBeenCalledWith(
      {}, // runtimeDeps().db
      "arjun",
      valid.provenance,
      valid.turns,
    );
  });

  it("rejects bad turns with 400 and enqueues nothing", async () => {
    vi.mocked(requireAgent).mockResolvedValue({ entity: "arjun" } as never);
    const res = await POST(post({ turns: [] }));
    expect(res.status).toBe(400);
    expect(enqueueCapture).not.toHaveBeenCalled();
  });
});