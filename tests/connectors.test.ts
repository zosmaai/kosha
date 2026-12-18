import { describe, expect, it } from "vitest";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";

// Async exec: the local fake servers below run in-process, and a sync child
// would block the event loop they need to accept connections.
const execFileAsync = promisify(execFile);
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, statSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ENGINE = join(fileURLToPath(new URL(".", import.meta.url)), "..", "connectors", "sync.mjs");

function sandbox(): string {
  const root = mkdtempSync(join(tmpdir(), "kosha-sync-"));
  // The engine exits at the config gate without sync.json — write a dummy config.
  mkdirSync(join(root, ".config", "kosha"), { recursive: true });
  writeFileSync(join(root, ".config", "kosha", "sync.json"), JSON.stringify({ koshaUrl: "http://x.invalid", token: "t" }));
  return root;
}

function run(root: string, args: string[], opts: { env?: Record<string, string>; stdin?: string } = {}): string {
  // The engine resolves its home from KOSHA_SYNC_HOME so tests never touch ~/.config.
  // DRY_RUN keeps the config-gated upload path from making real network calls.
  return execFileSync(process.execPath, [ENGINE, ...args], {
    encoding: "utf8",
    env: { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DRY_RUN: "1", ...opts.env },
    input: opts.stdin,
  });
}

describe("sync engine", () => {
  it("ship uploads a new file with harness prefix and records the manifest", () => {
    const root = sandbox();
    mkdirSync(join(root, "sess"), { recursive: true });
    const file = join(root, "sess", "s1.jsonl");
    writeFileSync(file, '{"type":"message"}\n');
    run(root, ["ship", "--harness", "claude", "--file", file]);
    expect(existsSync(join(root, ".config", "kosha", "sync-state.json"))).toBe(true);
    const state = JSON.parse(readFileSync(join(root, ".config", "kosha", "sync-state.json"), "utf8"));
    expect(state.files["claude/s1.jsonl"]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ship is idempotent: unchanged file is not re-uploaded", () => {
    const root = sandbox();
    mkdirSync(join(root, "sess"), { recursive: true });
    const file = join(root, "sess", "s1.jsonl");
    writeFileSync(file, '{"type":"message"}\n');
    const env = { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DRY_RUN: "1" };
    const first = execFileSync(process.execPath, [ENGINE, "ship", "--harness", "claude", "--file", file], { encoding: "utf8", env });
    const second = execFileSync(process.execPath, [ENGINE, "ship", "--harness", "claude", "--file", file], { encoding: "utf8", env });
    expect(first).toContain("upload");
    expect(second).toContain("skip");
  });

  it("tar members carry the harness prefix", () => {
    const root = sandbox();
    mkdirSync(join(root, "sess"), { recursive: true });
    const file = join(root, "sess", "s1.jsonl");
    writeFileSync(file, "x\n");
    const dump = join(root, "dump.tar.gz");
    execFileSync(process.execPath, [ENGINE, "ship", "--harness", "pi", "--file", file], {
      encoding: "utf8",
      env: { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DUMP: dump },
    });
    const listing = execFileSync("tar", ["-tzf", dump], { encoding: "utf8" });
    // tar lists the directory entry too — assert on the member, not exact equality.
    expect(listing).toContain("pi/s1.jsonl");
  });

  it("failed upload leaves the manifest untouched so the next sweep retries", () => {
    const root = sandbox();
    mkdirSync(join(root, ".pi", "agent", "sessions"), { recursive: true });
    writeFileSync(join(root, ".pi", "agent", "sessions", "s1.jsonl"), '{"type":"message"}\n');
    // No DRY_RUN: the real fetch to http://x.invalid fails and the engine must
    // fail open without persisting lastSweep, so the sweep stays retryable.
    const env = { ...process.env, KOSHA_SYNC_HOME: root };
    const statePath = join(root, ".config", "kosha", "sync-state.json");
    const first = spawnSync(process.execPath, [ENGINE, "sweep"], { encoding: "utf8", env });
    expect(first.status).toBe(0); // fail-open: never non-zero to the harness
    expect(first.stderr).toContain("kosha-sync:");
    expect(existsSync(statePath)).toBe(false); // nothing persisted on failure
    const second = spawnSync(process.execPath, [ENGINE, "sweep"], { encoding: "utf8", env });
    expect(second.stdout).not.toContain("throttled"); // retryable, not blocked for a day
    expect(existsSync(statePath)).toBe(false);
  });

  it("re-uploads a file whose content changed", () => {
    const root = sandbox();
    mkdirSync(join(root, "sess"), { recursive: true });
    const file = join(root, "sess", "s1.jsonl");
    writeFileSync(file, "v1\n");
    const first = run(root, ["ship", "--harness", "claude", "--file", file]);
    expect(first).toContain("upload");
    writeFileSync(file, "v2\n");
    const second = run(root, ["ship", "--harness", "claude", "--file", file]);
    expect(second).toContain("upload"); // hash differs → not "skip: unchanged"
    const state = JSON.parse(readFileSync(join(root, ".config", "kosha", "sync-state.json"), "utf8"));
    expect(state.files["claude/s1.jsonl"]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("backup-all ships files found by scanStore", () => {
    const root = sandbox();
    mkdirSync(join(root, ".pi", "agent", "sessions"), { recursive: true });
    writeFileSync(join(root, ".pi", "agent", "sessions", "s1.jsonl"), "x\n");
    const out = run(root, ["backup-all"]);
    expect(out).toContain("upload 1 file(s)");
    const state = JSON.parse(readFileSync(join(root, ".config", "kosha", "sync-state.json"), "utf8"));
    expect(state.files["pi/s1.jsonl"]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("sweep is throttled to once per day", () => {
    const root = sandbox();
    const env = { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DRY_RUN: "1" };
    const first = execFileSync(process.execPath, [ENGINE, "sweep"], { encoding: "utf8", env });
    const second = execFileSync(process.execPath, [ENGINE, "sweep"], { encoding: "utf8", env });
    expect(first).not.toContain("throttled");
    expect(second).toContain("throttled");
  });
});

describe("live memory commands", () => {
  it("recall dry-run builds the query with rerank=0 and filters", () => {
    const root = sandbox();
    const out = run(root, ["recall", "--query", "books", "--entity", "arjun", "--kind", "human"]);
    expect(out).toContain("dry-run GET /api/recall?");
    expect(out).toContain("rerank=0");
    expect(out).toContain("entity=arjun");
    expect(out).toContain("kind=human");
  });

  it("recall honors --limit for manual callers and defaults to 5 for injection", () => {
    const root = sandbox();
    expect(run(root, ["recall", "--query", "books", "--limit", "20"])).toContain("limit=20");
    expect(run(root, ["recall", "--query", "books"])).toContain("limit=5");
  });

  it("recall slices to --limit for manual callers and to 5 by default", async () => {
    const root = sandbox();
    const server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: Array.from({ length: 20 }, (_, i) => ({ content: `fact ${i}`, category: "fact", entity: "arjun", created_at: "2026-01-01" })) }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    writeFileSync(join(root, ".config", "kosha", "sync.json"), JSON.stringify({ koshaUrl: `http://127.0.0.1:${port}`, token: "t" }));
    const live = async (args: string[]) =>
      (await execFileAsync(process.execPath, [ENGINE, ...args], { encoding: "utf8", env: { ...process.env, KOSHA_SYNC_HOME: root } })).stdout;
    const lines = (out: string) => out.split("\n").filter((l) => l.startsWith("- [")).length;
    expect(lines(await live(["recall", "--query", "books", "--limit", "20"]))).toBe(20);
    expect(lines(await live(["recall", "--query", "books"]))).toBe(5); // injection path stays capped
    server.close();
  });

  it("recall fails open with no output when the server is unreachable", () => {
    const root = sandbox();
    // The sandbox sync.json points at http://x.invalid; there is no URL-override
    // env in sync.mjs — disable dry-run instead so the engine attempts a real
    // fetch that fails, and assert the fail-open contract (empty, exit 0).
    const out = run(root, ["recall", "--query", "books"], { env: { KOSHA_SYNC_DRY_RUN: "" } });
    expect(out).toBe("");
  });

  it("capture maps prompt/reply onto turns and dry-runs the POST", () => {
    const root = sandbox();
    const out = run(root, ["capture", "--stdin"], {
      stdin: JSON.stringify({ prompt: "hi", reply: "noted", provenance: { machine: "claude", session_id: "s1" } }),
    });
    expect(out).toContain("dry-run POST /api/capture");
    expect(out).toContain("hi");
  });

  it("capture defaults provenance.machine to capture (matches the route)", () => {
    const root = sandbox();
    const out = run(root, ["capture", "--stdin"], {
      stdin: JSON.stringify({ prompt: "hi", reply: "noted" }),
    });
    expect(out).toContain('"machine":"capture"');
  });

  it("capture is silent under KOSHA_SYNC_DISABLE (proof hygiene)", () => {
    const root = sandbox();
    const out = run(root, ["capture", "--stdin"], {
      env: { KOSHA_SYNC_DISABLE: "1" },
      stdin: JSON.stringify({ prompt: "hi", reply: "noted" }),
    });
    expect(out).toBe("");
  });

  it("directory and introduce dry-runs hit their routes", () => {
    const root = sandbox();
    expect(run(root, ["directory", "--query", "proof"])).toContain("dry-run GET /api/directory?q=proof");
    expect(run(root, ["introduce", "--bio", "x"])).toContain("dry-run PATCH /api/directory/self");
  });

  it("introduce prints the directory entry the person just created", async () => {
    const root = sandbox();
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      // The PATCH answer carries the caller's entity; the GET is the directory listing.
      if (req.method === "PATCH") res.end(JSON.stringify({ entity: "Arjun", bio: "platform" }));
      else res.end(JSON.stringify({ entities: [{ name: "arjun", kind: "human", bio: "platform", memory_count: 3 }] }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    writeFileSync(join(root, ".config", "kosha", "sync.json"), JSON.stringify({ koshaUrl: `http://127.0.0.1:${port}`, token: "t" }));
    const { stdout } = await execFileAsync(process.execPath, [ENGINE, "introduce", "--bio", "platform"], {
      encoding: "utf8",
      env: { ...process.env, KOSHA_SYNC_HOME: root }, // no DRY_RUN: talk to the local fake server
    });
    server.close();
    expect(stdout).toContain("- arjun (human) — platform — 3 memories");
  });
});

describe("claude hook state file", () => {
  const SCRIPTS = join(fileURLToPath(new URL(".", import.meta.url)), "..", "connectors", "claude", "scripts");

  function hookHome(): string {
    const home = mkdtempSync(join(tmpdir(), "kosha-hook-"));
    mkdirSync(join(home, ".config", "kosha"), { recursive: true });
    writeFileSync(join(home, ".config", "kosha", "sync.json"), JSON.stringify({ koshaUrl: "http://x.invalid", token: "t" }));
    copyFileSync(ENGINE, join(home, ".config", "kosha", "sync.mjs"));
    return home;
  }

  const statePath = (home: string) => join(home, ".config", "kosha", "claude-inject-state.json");

  it("inject.sh writes the prompt state 0600", () => {
    const home = hookHome();
    const res = spawnSync("bash", [join(SCRIPTS, "inject.sh")], {
      encoding: "utf8",
      input: JSON.stringify({ session_id: "s1", prompt: "hello" }),
      env: { ...process.env, HOME: home },
    });
    expect(res.status).toBe(0);
    expect(statSync(statePath(home)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(statePath(home), "utf8")).prompts.s1).toBe("hello");
  });

  it("inject.sh caps st.prompts at 200 entries", () => {
    const home = hookHome();
    const prompts = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`old${i}`, "p"]));
    writeFileSync(statePath(home), JSON.stringify({ prompts }));
    spawnSync("bash", [join(SCRIPTS, "inject.sh")], {
      encoding: "utf8",
      input: JSON.stringify({ session_id: "s1", prompt: "hello" }),
      env: { ...process.env, HOME: home },
    });
    const parsed = JSON.parse(readFileSync(statePath(home), "utf8"));
    expect(Object.keys(parsed.prompts).length).toBe(200);
    expect(parsed.prompts.s1).toBe("hello"); // the fresh prompt survives
  });

  it("stop-capture.sh consumes the prompt and keeps the state 0600", () => {
    const home = hookHome();
    writeFileSync(statePath(home), JSON.stringify({ prompts: { s1: "the prompt" } }));
    const res = spawnSync("bash", [join(SCRIPTS, "stop-capture.sh")], {
      encoding: "utf8",
      input: JSON.stringify({ session_id: "s1", last_assistant_message: "the reply" }),
      env: { ...process.env, HOME: home, KOSHA_SYNC_DRY_RUN: "1" },
    });
    expect(res.status).toBe(0);
    const parsed = JSON.parse(readFileSync(statePath(home), "utf8"));
    expect(parsed.prompts.s1).toBeUndefined();
    expect(statSync(statePath(home)).mode & 0o777).toBe(0o600);
  });
});

describe("connectors/install.sh", () => {
  const INSTALLER = join(fileURLToPath(new URL(".", import.meta.url)), "..", "connectors", "install.sh");

  function installHome(): string {
    const home = mkdtempSync(join(tmpdir(), "kosha-install-"));
    mkdirSync(join(home, ".pi", "agent", "sessions"), { recursive: true });
    writeFileSync(join(home, ".pi", "agent", "sessions", "s1.jsonl"), "x\n");
    return home;
  }

  it("writes config 0600 and skips the full backup when stdin is not a tty", () => {
    const home = installHome();
    const res = spawnSync("bash", [INSTALLER], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, KOSHA_URL: "http://x.invalid", KOSHA_UPLOAD_TOKEN: "t" },
    });
    expect(res.status).toBe(0);
    const cfg = join(home, ".config", "kosha", "sync.json");
    expect(existsSync(cfg)).toBe(true);
    expect(statSync(cfg).mode & 0o777).toBe(0o600);
    expect(res.stdout).toContain("NOT uploaded");
    expect(existsSync(join(home, ".config", "kosha", "sync-state.json"))).toBe(false);
  });

  it("fails with a clear message when KOSHA_URL is unset", () => {
    const home = installHome();
    const res = spawnSync("bash", [INSTALLER], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, KOSHA_UPLOAD_TOKEN: "t", KOSHA_URL: undefined },
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("KOSHA_URL");
  });
});
