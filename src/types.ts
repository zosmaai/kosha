export type Category = "fact" | "lesson" | "howto";
export const CATEGORIES: readonly Category[] = ["fact", "lesson", "howto"];

/** A memory as returned to the model. */
export interface MemoryHit {
  id: string;
  category: Category;
  content: string;
  entity: string;
  created_at: string;
  provenance: Record<string, unknown>;
}
