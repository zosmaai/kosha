import { pathToFileURL } from "node:url";
import { createDb } from "../db";
import { getSecret, loadSecretsKey } from "../secrets";
import { buildWalgEnv, parseDestination } from "./env";

/** Shell-quoted `KEY='value'` lines for sourcing (single-quote escape). */
export function formatEnvLines(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}='${v.replace(/'/g, "'\\''")}'`)
    .join("\n");
}

/** Decrypt the stored backup.destination secret into WALG_* and AWS_* env. */
export async function resolveDestinationEnv(): Promise<Record<string, string>> {
  const db = createDb(process.env.KOSHA_DSN ?? "");
  try {
    const blob = await getSecret(db, loadSecretsKey(), "backup.destination");
    if (!blob) throw new Error("backup.destination not set");
    return buildWalgEnv(parseDestination(blob));
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(formatEnvLines(await resolveDestinationEnv()) + "\n");
  } catch (err) {
    process.stderr.write(`[resolve-env] ${(err as Error).message}\n`);
    process.exit(1);
  }
}