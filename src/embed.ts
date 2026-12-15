export type Embedder = (text: string) => Promise<number[]>;

export interface EmbedConfig {
  endpoint: string;
  embeddingModel: string;
  embeddingDim: number;
}

export function createEmbedder(cfg: EmbedConfig, fetchImpl: typeof fetch = fetch): Embedder {
  if (!cfg.endpoint || !cfg.embeddingModel) {
    throw new Error("kosha: embeddings need KOSHA_ENDPOINT and KOSHA_EMBEDDING_MODEL");
  }
  const url = `${cfg.endpoint.replace(/\/+$/, "")}/embeddings`;
  return async (text) => {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: cfg.embeddingModel, input: text }),
    });
    if (!response.ok) {
      throw new Error(`embedding request failed: ${response.status}`);
    }
    const body = (await response.json()) as { data?: { embedding?: number[] }[] };
    const vector = body.data?.[0]?.embedding;
    if (!vector || vector.length === 0) {
      throw new Error("embedding response contained no vector");
    }
    if (vector.length !== cfg.embeddingDim) {
      throw new Error(
        `embedding dim ${vector.length} does not match configured embeddingDim ${cfg.embeddingDim}`,
      );
    }
    return vector;
  };
}
