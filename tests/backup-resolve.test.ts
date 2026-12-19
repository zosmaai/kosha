import { describe, expect, it } from "vitest";
import { formatEnvLines } from "../src/backup/resolve-env";

describe("formatEnvLines", () => {
  it("single-quotes values and escapes embedded single quotes", () => {
    expect(formatEnvLines({ WALG_FILE_PREFIX: "/backups/kosha" })).toBe("WALG_FILE_PREFIX='/backups/kosha'");
    expect(formatEnvLines({ AWS_SECRET_ACCESS_KEY: "a'b" })).toBe("AWS_SECRET_ACCESS_KEY='a'\\''b'");
  });
});