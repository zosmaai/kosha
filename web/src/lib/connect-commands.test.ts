import { describe, expect, it } from "vitest";
import { harnessCommands, installCommand } from "./connect-commands";

describe("installCommand", () => {
  it("interpolates the token into the installer env", () => {
    expect(installCommand("tok123")).toBe("KOSHA_UPLOAD_TOKEN=tok123 bash connectors/install.sh");
  });
});

describe("harnessCommands", () => {
  it("mirrors runbook §1 for pi, claude code and opencode", () => {
    expect(harnessCommands()).toEqual([
      { id: "pi", label: "pi", command: "pi install <repo>/connectors/pi" },
      {
        id: "claude",
        label: "claude code",
        command: "claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync",
      },
      {
        id: "opencode",
        label: "opencode",
        command: "cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts",
      },
    ]);
  });
});
