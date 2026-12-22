/** Pure metric functions for the retrieval bench — no DB, no I/O. */

/** Fraction of relevant ids found in the top-k window. */
export function recallAtK(relevant: string[], top: string[], k: number): number {
  if (relevant.length === 0) return 1;
  if (top.length === 0) return 0;
  const hits = top.slice(0, k).filter((id) => relevant.includes(id)).length;
  return hits / relevant.length;
}

/** Relevant share of the returned window (denominator min(k, returned)). */
export function precisionInTopK(relevant: string[], top: string[], k: number): number {
  if (top.length === 0) return 0;
  const window = top.slice(0, k);
  return window.filter((id) => relevant.includes(id)).length / window.length;
}

/** Noise-labeled share of the returned window (same denominator as precision). */
export function noiseRate(noise: string[], top: string[], k: number): number {
  if (top.length === 0) return 0;
  const window = top.slice(0, k);
  return window.filter((id) => noise.includes(id)).length / window.length;
}

/** Percentile with linear interpolation (numpy 'linear'); 0 for empty input. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * (p / 100);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Held-out queries start here: indices 0..HELD_OUT_FROM-1 are the tuning split. */
export const HELD_OUT_FROM = 16;

export interface QueryScores {
  relevant: string[];
  noise: string[];
  scores: { id: string; score: number }[];
}

/**
 * Pool pre-minScore-filter rerank scores by (query, label). Labels are
 * per-query — an id can be noise on one query and relevant on another — so a
 * score counts under the label the query that produced it assigned.
 */
export function scorePoolByLabel(queries: QueryScores[]): { relevant: number[]; noise: number[] } {
  const relevant: number[] = [];
  const noise: number[] = [];
  for (const q of queries) {
    const rel = new Set(q.relevant);
    const noi = new Set(q.noise);
    for (const { id, score } of q.scores) {
      if (rel.has(id)) relevant.push(score);
      else if (noi.has(id)) noise.push(score);
    }
  }
  return { relevant, noise };
}

/** Separation gate: both sides non-empty and mean relevant strictly above mean noise. */
export function separationPasses(pool: { relevant: number[]; noise: number[] }): boolean {
  if (pool.relevant.length === 0 || pool.noise.length === 0) return false;
  return mean(pool.relevant) > mean(pool.noise);
}