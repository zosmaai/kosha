import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const ENGINE = join(homedir(), ".config", "kosha", "sync.mjs");

export default function (pi: ExtensionAPI) {
  // Session end: throttled sweep, detached — a sync error must never
  // block the harness, and the 1.5s-class shutdown window is not ours to spend.
  pi.on("session_shutdown", () => {
    try {
      spawn(process.execPath, [ENGINE, "sweep"], { detached: true, stdio: "ignore" }).unref();
    } catch {
      // fail-open
    }
  });
}
