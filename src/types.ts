export type Category = "fact" | "lesson" | "howto";
export const CATEGORIES: readonly Category[] = ["fact", "lesson", "howto"];

export const CATEGORY_DESCRIPTION =
  "fact = durable fact, preference, or how things are done here; " +
  "lesson = a mistake made and what not to do; " +
  "howto = a procedure that was done and corrected, so the next agent does not redo the correction.";

/** A memory as returned to the model. */
export interface MemoryHit {
  id: string;
  category: Category;
  content: string;
  entity: string;
  created_at: string;
  provenance: Record<string, unknown>;
}
