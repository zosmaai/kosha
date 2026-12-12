import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";

const SCHEMA_PATH = join(dirname(fileURLToPath(import.meta.url)), "schema.sql");

export function schemaSql(dim: number): string {
  if (!Number.isInteger(dim) || dim < 1 || dim > 2000) {
    throw new Error(`invalid embedding dimension: ${dim} (expected an integer 1..2000)`);
  }
  return readFileSync(SCHEMA_PATH, "utf8").replaceAll("__DIM__", String(dim));
}

export async function applySchema(db: Db, dim: number): Promise<void> {
  await db.query(schemaSql(dim));
}
