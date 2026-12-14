import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { json } from "@/lib/http";
import { getPool } from "@/lib/pool";
import { resolveUploadToken } from "@/lib/upload-token";

const ENTITY_RE = /^[a-z0-9][a-z0-9-]*$/;

function bearerToken(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

export async function POST(request: Request) {
  const token = bearerToken(request);
  if (!token) return json({ error: "missing bearer token" }, 401);

  let owner;
  try {
    owner = await resolveUploadToken(getPool(), token);
  } catch (error) {
    console.error(error);
    return json({ error: "internal error" }, 500);
  }
  if (!owner) return json({ error: "invalid or revoked token" }, 401);
  if (!ENTITY_RE.test(owner.entity)) return json({ error: "internal error" }, 500);
  if (!request.body) return json({ error: "empty body" }, 400);

  const dir = await mkdtemp(path.join(tmpdir(), "kosha-upload-"));
  const archive = path.join(dir, "sessions.tar.gz");
  try {
    // Stream to disk: session archives run to gigabytes.
    await pipeline(Readable.fromWeb(request.body as unknown as NodeReadableStream), createWriteStream(archive));

    // List first: GNU tar refuses `..` members and strips leading `/`, and a
    // failed listing means nothing was extracted.
    const listing = execFileSync("tar", ["-tzf", archive], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const files = listing.split("\n").filter((name) => name.endsWith(".jsonl")).length;

    const staging = path.join(
      process.env.KOSHA_STAGING_DIR ?? path.join(homedir(), "kosha-staging"),
      owner.entity,
    );
    await mkdir(staging, { recursive: true });
    execFileSync("tar", ["-xzf", archive, "-C", staging]);
    return json({ entity: owner.entity, files });
  } catch (error) {
    console.error(error);
    return json({ error: "archive could not be extracted" }, 400);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
