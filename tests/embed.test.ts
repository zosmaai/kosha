import { describe, expect, it } from "vitest";
import { createEmbedder } from "../src/embed.js";
import { fakeFetch } from "./fakes.js";

const cfg = {
  endpoint: "http://llm:8001/v1",
  embeddingModel: "bge-m3",
  embeddingDim: 3,
};

describe("createEmbedder", () => {
  it("posts to /embeddings and returns the vector", async () => {
    const { impl, requests } = fakeFetch({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
    const embed = createEmbedder(cfg, impl);
    expect(await embed("hello")).toEqual([0.1, 0.2, 0.3]);
    expect(requests[0].url).toBe("http://llm:8001/v1/embeddings");
    expect(requests[0].body).toEqual({ model: "bge-m3", input: "hello" });
  });

  it("throws on a non-2xx response", async () => {
    const { impl } = fakeFetch({ error: "boom" }, 500);
    const embed = createEmbedder(cfg, impl);
    await expect(embed("hello")).rejects.toThrow(/500/);
  });

  it("throws when the vector length disagrees with embeddingDim", async () => {
    const { impl } = fakeFetch({ data: [{ embedding: [0.1, 0.2] }] });
    const embed = createEmbedder(cfg, impl);
    await expect(embed("hello")).rejects.toThrow(/dim/);
  });

  it("throws when the response carries no vector", async () => {
    const { impl } = fakeFetch({ data: [] });
    const embed = createEmbedder(cfg, impl);
    await expect(embed("hello")).rejects.toThrow(/no vector/);
  });
});
