export interface HarnessCommand {
  id: string;
  label: string;
  command: string;
}

/** Recommended install line; mirrors docs/connectors-runbook.md §1. */
export function installCommand(token: string): string {
  return `KOSHA_UPLOAD_TOKEN=${token} bash connectors/install.sh`;
}

/** Per-harness adapter commands; mirrors docs/connectors-runbook.md §1. */
export function harnessCommands(): HarnessCommand[] {
  return [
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
  ];
}
