import { describe, expect, it } from "vitest";
import { parseSettingsInput } from "./settings";
import { BadInput } from "./validate";

describe("parseSettingsInput", () => {
  it("validates the accessControl boolean", () => {
    expect(parseSettingsInput({ accessControl: true })).toEqual({ accessControl: true });
    expect(parseSettingsInput({ accessControl: false })).toEqual({ accessControl: false });
    expect(parseSettingsInput({ accessControl: null })).toEqual({ accessControl: null });
    expect(() => parseSettingsInput({ accessControl: "yes" })).toThrow(BadInput);
    expect(() => parseSettingsInput({ accessControl: "yes" })).toThrow("accessControl must be a boolean");
  });
});
