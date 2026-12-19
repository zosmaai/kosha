/**
 * Destination storage config for the backup sidecar (Phase 8 / E1).
 * Stored encrypted in D0 (secrets table) under the name `backup.destination`:
 *   {"type":"file","prefix":"/backups/kosha"}
 *   {"type":"s3","prefix":"s3://bucket/kosha","accessKeyId":"...","secretAccessKey":"...",
 *    "endpoint":"https://...","forcePathStyle":true}   // endpoint/forcePathStyle optional
 */

export interface DestinationConfig {
  type: "file" | "s3";
  prefix: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  endpoint?: string;
  forcePathStyle?: boolean;
}

export function parseDestination(json: string): DestinationConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("backup.destination is not valid JSON");
  }
  const d = raw as Partial<DestinationConfig> | null;
  if (!d || typeof d !== "object") throw new Error("backup.destination must be a JSON object");
  if (d.type !== "file" && d.type !== "s3") {
    throw new Error(`backup.destination.type must be "file" or "s3", got ${JSON.stringify(d.type)}`);
  }
  if (typeof d.prefix !== "string" || !d.prefix) throw new Error("backup.destination.prefix must be a non-empty string");
  if (d.type === "s3") {
    if (!/^s3:\/\//.test(d.prefix)) throw new Error('s3 destination prefix must start with "s3://"');
    if (typeof d.accessKeyId !== "string" || !d.accessKeyId) throw new Error("s3 destination needs accessKeyId");
    if (typeof d.secretAccessKey !== "string" || !d.secretAccessKey) throw new Error("s3 destination needs secretAccessKey");
    if (d.endpoint !== undefined && typeof d.endpoint !== "string") throw new Error("endpoint must be a string");
    if (d.forcePathStyle !== undefined && typeof d.forcePathStyle !== "boolean") throw new Error("forcePathStyle must be a boolean");
  }
  return d as DestinationConfig;
}

/** Map a destination to the WALG_* and AWS_* env vars wal-g reads (verified names, v3.0.10). */
export function buildWalgEnv(dest: DestinationConfig): Record<string, string> {
  if (dest.type === "file") return { WALG_FILE_PREFIX: dest.prefix };
  const env: Record<string, string> = {
    WALG_S3_PREFIX: dest.prefix,
    AWS_ACCESS_KEY_ID: dest.accessKeyId as string,
    AWS_SECRET_ACCESS_KEY: dest.secretAccessKey as string,
  };
  if (dest.endpoint) env.AWS_ENDPOINT = dest.endpoint;
  if (dest.forcePathStyle) env.AWS_S3_FORCE_PATH_STYLE = "true";
  return env;
}