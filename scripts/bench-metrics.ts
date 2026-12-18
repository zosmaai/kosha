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