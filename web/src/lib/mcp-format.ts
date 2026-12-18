import type { ProfileResult } from "@kosha/profile";
import type { RememberResult } from "@kosha/remember";
import { CATEGORIES, type MemoryHit } from "@kosha/types";
import { ClaimsError } from "./mcp-claims";
import { BadInput } from "./validate";

const reason = (error: unknown) => (error instanceof Error && error.name ? error.name : "error");

/** One line, never a stack trace. */
export function failure(tool: string, error: unknown): string {
  if (error instanceof BadInput || error instanceof ClaimsError) return `kosha ${tool}: ${error.message}`;
  console.error(error);
  return `kosha ${tool}: internal error`;
}

export function formatRemember(result: RememberResult): string {
  // The durability validator can refuse a memory outright; say so and say how to fix it.
  if (result.action === "rejected") {
    return `Not stored: the durability check scored this ${result.probability.toFixed(2)}. If it is durable knowledge, say why — e.g. "we decided X because Y".`;
  }
  if (result.action === "duplicate") return `Already known (memory ${result.id}); nothing stored.`;
  if (result.action === "superseded") {
    const count = result.superseded_ids.length;
    return `Stored memory ${result.id} and superseded ${count} earlier entr${count === 1 ? "y" : "ies"}: ${result.superseded_ids.join(", ")}.`;
  }
  return `Stored memory ${result.id}.`;
}

export function formatRecall(results: MemoryHit[]): string {
  if (results.length === 0) return "No company memory matched.";
  const lines = results.map((hit) => {
    const source = (hit.provenance as { session_id?: string }).session_id;
    const line = `- [${hit.category}] (${hit.entity}, ${hit.created_at.slice(0, 10)}, ${hit.id}) ${hit.content}`;
    return source ? `${line}\n  session: ${source}` : line;
  });
  return `${results.length} memor${results.length === 1 ? "y" : "ies"}:\n${lines.join("\n")}`;
}

export function formatProfile(result: ProfileResult): string {
  if (result.entries.length === 0) return `No company memory for ${result.entity}.`;
  const lines: string[] = [`Profile: ${result.entity}`];
  for (const category of CATEGORIES) {
    const entries = result.entries.filter((entry) => entry.category === category);
    if (entries.length === 0) continue;
    lines.push(`\n## ${category}`);
    for (const entry of entries) lines.push(`- (${entry.created_at.slice(0, 10)}) ${entry.content}`);
  }
  if (result.truncated) lines.push("\n(truncated at 200 entries)");
  return lines.join("\n");
}

/** Recall never fails a task: any throw degrades to text the model can read. */
export async function safeRecall(run: () => Promise<MemoryHit[]>): Promise<string> {
  try {
    return formatRecall(await run());
  } catch (error) {
    console.error(error);
    return `kosha: recall unavailable (${reason(error)})`;
  }
}