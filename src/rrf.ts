export interface Ranked {
  id: string;
}

/**
 * Reciprocal rank fusion (Cormack et al.). k=60 is the customary constant.
 * Ties break by id so results are deterministic.
 */
export function reciprocalRankFusion(
  lists: Ranked[][],
  k = 60,
): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((item, index) => {
      scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (k + index + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
