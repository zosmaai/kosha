#!/usr/bin/env node
// kosha sync engine — dependency-free Node ESM. Ships session files to
// POST /api/upload-sessions. Fail-open: errors are logged, never thrown at
// the harness. Test hooks: KOSHA_SYNC_HOME (state root), KOSHA_SYNC_DRY_RUN
// (print instead of upload), KOSHA_SYNC_DUMP (write the tarball to a path).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env.KOSHA_SYNC_HOME ?? homedir();
const CONFIG = join(ROOT, ".config", "kosha", "sync.json");
const STATE = join(ROOT, ".config", "kosha", "sync-state.json");
const NEW_COMMANDS = ["recall", "capture", "directory", "introduce"];

function loadState() {
  try {
    return JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    return { files: {}, lastSweep: "" };
  }
}

function saveState(state) {
  mkdirSync(join(ROOT, ".config", "kosha"), { recursive: true });
  const tmp = `${STATE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  execFileSync("mv", [tmp, STATE]); // atomic rename
}

function loadConfig() {
  try {
    const cfg = JSON.parse(readFileSync(CONFIG, "utf8"));
    if (!cfg.koshaUrl || !cfg.token) return null;
    return cfg;
  } catch {
    return null;
  }
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function upload(cfg, archive) {
  if (process.env.KOSHA_SYNC_DUMP) {
    execFileSync("cp", [archive, process.env.KOSHA_SYNC_DUMP]);
    return;
  }
  if (process.env.KOSHA_SYNC_DRY_RUN) {
    console.log(`dry-run upload ${(readFileSync(archive)).length} bytes`);
    return;
  }
  const body = readFileSync(archive);
  const res = await fetch(`${cfg.koshaUrl.replace(/\/$/, "")}/api/upload-sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/gzip" },
    body,
  });
  if (!res.ok) throw new Error(`upload failed: HTTP ${res.status} ${await res.text()}`);
}

async function api(cfg, method, path, body, timeoutMs = 4000) {
  if (process.env.KOSHA_SYNC_DRY_RUN) {
    console.log(`dry-run ${method} ${path}${body ? " " + JSON.stringify(body) : ""}`);
    return null;
  }
  const res = await fetch(`${cfg.koshaUrl.replace(/\/$/, "")}${path}`, {
    method,
    headers: { authorization: `Bearer ${cfg.token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${method} ${path} failed: HTTP ${res.status}`);
  return res.json();
}

function scanStore(globRoot, pattern) {
  if (!existsSync(globRoot)) return [];
  // Shallow recursive scan: <root>/**/<pattern> via find, portable across bash versions.
  const out = execFileSync("find", [globRoot, "-type", "f", "-name", pattern], { encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

function planUpload(state, entries) {
  const fresh = [];
  for (const { harness, file } of entries) {
    const rel = `${harness}/${basename(file)}`;
    const sha = sha256(file);
    if (state.files[rel] === sha) continue;
    fresh.push({ harness, file, rel, sha });
  }
  return fresh;
}

async function shipEntries(entries) {
  if (entries.length === 0) {
    console.log("nothing new");
    return;
  }
  const cfg = loadConfig();
  if (!cfg) {
    console.error("no config at", CONFIG, "— run connectors/install.sh");
    return;
  }
  const state = loadState();
  const dir = mkdtempSync(join(tmpdir(), "kosha-sync-"));
  const archive = join(dir, "sessions.tar.gz");
  try {
    for (const { harness, file } of entries) {
      mkdirSync(join(dir, harness), { recursive: true });
      execFileSync("cp", [file, join(dir, harness, basename(file))]);
    }
    execFileSync("tar", ["-czf", archive, "-C", dir, ...new Set(entries.map((e) => e.harness))]);
    await upload(cfg, archive);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const e of entries) state.files[e.rel] = e.sha;
  saveState(state);
  console.log(`upload ${entries.length} file(s)`);
}

async function main() {
  const [, , command, ...rest] = process.argv;
  const arg = (name) => {
    const i = rest.indexOf(name);
    return i === -1 ? "" : rest[i + 1];
  };
  // Proof hygiene: live capture/ship must not write to production memory during
  // proof runs. recall/directory/introduce keep working so injection still works.
  if (process.env.KOSHA_SYNC_DISABLE && ["capture", "ship", "sweep", "backup-all"].includes(command)) process.exit(0);
  try {
    if (NEW_COMMANDS.includes(command)) {
      const cfg = loadConfig();
      if (!cfg) process.exit(0);
      try {
        if (command === "recall") {
          const query = arg("--query");
          if (!query) process.exit(0);
          // Injection callers pass no --limit → 5 (the injection cap); manual callers may ask for more.
          const rawLimit = Number(arg("--limit"));
          const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.trunc(rawLimit) : 5;
          const params = new URLSearchParams({ q: query, rerank: "0", limit: String(limit) });
          for (const key of ["entity", "kind", "category", "since"]) {
            const value = arg(`--${key}`);
            if (value) params.set(key, value);
          }
          const data = await api(cfg, "GET", `/api/recall?${params}`);
          if (!data) return;
          const hits = (data.results ?? []).slice(0, limit);
          if (hits.length === 0) return;
          const lines = hits.map((hit) => {
            const content = hit.content.length > 200 ? `${hit.content.slice(0, 200)}…` : hit.content;
            return `- [${hit.category}] (${hit.entity}, ${String(hit.created_at ?? "").slice(0, 10)}) ${content}`;
          });
          console.log(`Kosha company memory (auto-injected; verify before acting on it):\n${lines.join("\n")}`);
        } else if (command === "capture") {
          if (!rest.includes("--stdin")) process.exit(0);
          let payload;
          try { payload = JSON.parse(readFileSync(0, "utf8")); } catch { process.exit(0); }
          // Truncate here so the route's 4000-char cap never fires from a harness.
          const prompt = String(payload.prompt ?? "").slice(0, 4000);
          const reply = String(payload.reply ?? "").slice(0, 4000);
          if (!prompt.trim() && !reply.trim()) process.exit(0);
          const prov = payload.provenance ?? {};
          // Map {prompt, reply} (spec §4 stdin shape) onto the turns shape the
          // route consumes (spec §1). ZOS-397: the route returns 202 after a
          // durable enqueue; the 60s timeout is now a harmless upper bound.
          await api(cfg, "POST", "/api/capture", {
            turns: [{ role: "user", text: prompt }, { role: "assistant", text: reply }],
            provenance: { machine: prov.machine ?? "capture", session_id: prov.session_id ?? null },
          }, 60000);
        } else if (command === "directory") {
          const q = arg("--query");
          const data = await api(cfg, "GET", q ? `/api/directory?q=${encodeURIComponent(q)}` : "/api/directory");
          if (!data) return;
          const entities = data.entities ?? [];
          console.log(entities.length === 0 ? "directory empty" : entities.map((e) => `- ${e.name} (${e.kind})${e.bio ? ` — ${e.bio}` : ""} — ${e.memory_count} memories`).join("\n"));
        } else if (command === "introduce") {
          const bio = arg("--bio");
          if (!bio) process.exit(0);
          const res = await api(cfg, "PATCH", "/api/directory/self", { bio });
          if (!res?.entity) return; // dry-run: the dry-run line already printed
          // Show the directory entry the person just created — what agents will see.
          try {
            const dir = await api(cfg, "GET", `/api/directory?q=${encodeURIComponent(res.entity)}`);
            const list = dir?.entities ?? [];
            const entry = list.find((e) => String(e.name).toLowerCase() === String(res.entity).toLowerCase()) ?? list[0];
            console.log(entry ? `- ${entry.name} (${entry.kind})${entry.bio ? ` — ${entry.bio}` : ""} — ${entry.memory_count} memories` : `profile updated: ${bio}`);
          } catch {
            console.log(`profile updated: ${bio}`);
          }
        }
      } catch { /* fail open: the harness never sees a sync error */ }
      return;
    }
    if (command === "ship") {
      const harness = arg("--harness");
      const file = arg("--file");
      if (!["pi", "claude", "opencode"].includes(harness) || !existsSync(file)) {
        console.error("usage: sync.mjs ship --harness <pi|claude|opencode> --file <path>");
        process.exit(0);
      }
      const state = loadState();
      const entries = planUpload(state, [{ harness, file }]);
      if (entries.length === 0) {
        console.log("skip: unchanged");
        return;
      }
      await shipEntries(entries);
    } else if (command === "backup-all" || command === "sweep") {
      const state = loadState();
      if (command === "sweep" && state.lastSweep === today()) {
        console.log("throttled: swept today");
        return;
      }
      const entries = [
        ...scanStore(join(ROOT, ".pi", "agent", "sessions"), "*.jsonl").map((file) => ({ harness: "pi", file })),
        ...scanStore(join(ROOT, ".claude", "projects"), "*.jsonl").map((file) => ({ harness: "claude", file })),
      ];
      const fresh = planUpload(state, entries);
      if (fresh.length === 0) {
        console.log("nothing new");
        if (command === "sweep") {
          state.lastSweep = today();
          saveState(state);
        }
        return;
      }
      await shipEntries(fresh);
      // Mark the sweep done only after the upload succeeded: a failed upload
      // must stay retryable, not blocked for a day. Reload so the in-memory
      // planUpload mutations keep their existing (unpersisted) semantics.
      if (command === "sweep") {
        const s = loadState();
        s.lastSweep = today();
        saveState(s);
      }
    } else {
      console.error("usage: sync.mjs <ship|backup-all|sweep|recall|capture|directory|introduce>");
      process.exit(0);
    }
  } catch (error) {
    // Fail-open: the harness must never see a non-zero exit from a sync error.
    console.error("kosha-sync:", error instanceof Error ? error.message : String(error));
    process.exit(0);
  }
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) await main();

export { loadState, saveState, planUpload, scanStore };
