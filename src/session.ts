export interface SessionDoc {
  sessionId: string;
  cwd: string;
  model: string | null;
  text: string;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: string; text: string } =>
      !!block && typeof block === "object" && (block as { type?: string }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

/** pi session JSONL → the transcript worth distilling. Invalid lines are skipped. */
export function parseSessionText(raw: string, fallbackId: string): SessionDoc {
  let sessionId = fallbackId;
  let cwd = "";
  let model: string | null = null;
  const parts: string[] = [];

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type === "session") {
      if (typeof entry.id === "string") sessionId = entry.id;
      if (typeof entry.cwd === "string") cwd = entry.cwd;
    } else if (entry.type === "model_change") {
      if (typeof entry.modelId === "string") model = entry.modelId;
    } else if (entry.type === "message") {
      const message = entry.message as { role?: string; content?: unknown } | undefined;
      const role = message?.role;
      if (role !== "user" && role !== "assistant") continue;
      const content = textOf(message?.content).trim();
      if (content) parts.push(`${role}: ${content}`);
    }
  }

  return { sessionId, cwd, model, text: parts.join("\n\n") };
}

/** claude code session JSONL → SessionDoc. Text blocks only; tool_use,
 *  tool_result, isMeta, sidechain and summary entries are skipped. Invalid lines are skipped. */
export function parseClaudeText(raw: string, fallbackId: string): SessionDoc {
  const parts: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    if (entry.isMeta === true || entry.isSidechain === true) continue;
    const message = entry.message as { role?: string; content?: unknown } | undefined;
    const role = message?.role;
    if (role !== "user" && role !== "assistant") continue;
    const content = textOf(message?.content).trim();
    if (content) parts.push(`${role}: ${content}`);
  }
  return { sessionId: fallbackId, cwd: "", model: null, text: parts.join("\n\n") };
}

/** opencode export JSONL ({role,text,ts} lines) → SessionDoc.
 *  Written by the opencode connector; ts is not needed for distillation. */
export function parseOpencodeText(raw: string, fallbackId: string): SessionDoc {
  const parts: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: { role?: string; text?: string };
    try {
      entry = JSON.parse(line) as { role?: string; text?: string };
    } catch {
      continue;
    }
    if (entry.role !== "user" && entry.role !== "assistant") continue;
    const text = (entry.text ?? "").trim();
    if (text) parts.push(`${entry.role}: ${text}`);
  }
  return { sessionId: fallbackId, cwd: "", model: null, text: parts.join("\n\n") };
}

/** Split on paragraph boundaries, hard-splitting any paragraph over the cap. */
export function chunkText(text: string, maxChars = 60_000): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const paragraph of text.split(/\n{2,}/)) {
    const piece = paragraph.trim();
    if (!piece) continue;
    if (piece.length > maxChars) {
      if (current) { chunks.push(current); current = ""; }
      for (let i = 0; i < piece.length; i += maxChars) chunks.push(piece.slice(i, i + maxChars));
      continue;
    }
    if (current && current.length + piece.length + 2 > maxChars) { chunks.push(current); current = piece; }
    else current = current ? `${current}\n\n${piece}` : piece;
  }
  if (current) chunks.push(current);
  return chunks;
}
