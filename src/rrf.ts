export interface Ranked {
  id: string;
}

/**
 * Reciprocal rank fusion (Cormack et al.). k=60 is the customary constant.
 * `weights[i]` multiplies list i's contribution (default 1 = equal-weight).
 * Ties break by id so results are deterministic.
 */
export function reciprocalRankFusion(
  lists: Ranked[][],
  k = 60,
  weights?: number[],
): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  lists.forEach((list, listIndex) => {
    const weight = weights?.[listIndex] ?? 1;
    list.forEach((item, index) => {
      scores.set(item.id, (scores.get(item.id) ?? 0) + weight / (k + index + 1));
    });
  });
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}