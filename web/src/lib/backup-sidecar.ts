/** Server-side client for the backup sidecar control API (Phase 9 / E2).
 *  Compose-network only; the sidecar has no published port. Failures come
 *  back as ok:false (status 0 = unreachable) — routes map them, they never
 *  throw into the Next error page. */
export interface SidecarResult<T> {
  ok: boolean;
  status: number;
  body: T | null;
}

export function sidecarConfigured(): boolean {
  return Boolean(process.env.KOSHA_BACKUP_API_TOKEN);
}

export async function sidecarRequest<T>(method: string, path: string, body?: unknown): Promise<SidecarResult<T>> {
  const base = process.env.KOSHA_BACKUP_API_URL ?? "http://backup:8793";
  try {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${process.env.KOSHA_BACKUP_API_TOKEN}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let parsed: T | null = null;
    try {
      parsed = text ? (JSON.parse(text) as T) : null;
    } catch {
      parsed = null;
    }
    return { ok: response.ok, status: response.status, body: parsed };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}