import { describe, expect, it } from "vitest";
import { parseSourceInput, parseSourcePatch } from "./sources";
import { BadInput } from "./validate";

describe("parseSourceInput", () => {
  it("accepts a minimal create and normalizes the entity", () => {
    expect(parseSourceInput({ adapter: "google", entity: " Someone " })).toEqual({
      adapter: "google",
      entity: "someone",
      config: {},
    });
  });

  it("carries optional config, secret, enabled", () => {
    expect(
      parseSourceInput({ adapter: "google", entity: "someone", config: { mailboxes: [] }, secret: "google-sa", enabled: true }),
    ).toEqual({ adapter: "google", entity: "someone", config: { mailboxes: [] }, secret: "google-sa", enabled: true });
  });

  it("rejects malformed bodies", () => {
    expect(() => parseSourceInput(null)).toThrow(BadInput);
    expect(() => parseSourceInput({ entity: "someone" })).toThrow(/adapter/);
    expect(() => parseSourceInput({ adapter: "google" })).toThrow(/entity/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", config: [] })).toThrow(/config/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", secret: "" })).toThrow(/secret/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", enabled: "yes" })).toThrow(/enabled/);
  });

  it("carries a validated schedule", () => {
    expect(
      parseSourceInput({ adapter: "sessions", entity: "someone", schedule: { mode: "cron", cron: "0 9 * * 1-5" } }).schedule,
    ).toEqual({ mode: "cron", cron: "0 9 * * 1-5" });
    expect(() => parseSourceInput({ adapter: "sessions", entity: "someone", schedule: { mode: "weekly" } })).toThrow(BadInput);
    expect(() => parseSourceInput({ adapter: "sessions", entity: "someone", schedule: "daily" })).toThrow(BadInput);
  });
});

describe("parseSourcePatch", () => {
  it("accepts partial updates", () => {
    expect(parseSourcePatch({ enabled: false })).toEqual({ enabled: false });
    expect(parseSourcePatch({ config: {} })).toEqual({ config: {} });
    expect(parseSourcePatch({ secret: null })).toEqual({ secret: null });
  });

  it("requires at least one field and rejects malformed ones", () => {
    expect(() => parseSourcePatch({})).toThrow(BadInput);
    expect(() => parseSourcePatch({})).toThrow(/nothing to update \(config, secret, enabled, schedule\)/);
    expect(() => parseSourcePatch({ enabled: 1 })).toThrow(/enabled/);
    expect(() => parseSourcePatch({ config: "x" })).toThrow(/config/);
    expect(() => parseSourcePatch({ secret: "" })).toThrow(/secret/);
  });

  it("patches a validated schedule", () => {
    expect(parseSourcePatch({ schedule: { mode: "on-change" } })).toEqual({ schedule: { mode: "on-change" } });
    expect(() => parseSourcePatch({ schedule: { mode: "cron", cron: "nope" } })).toThrow(BadInput);
  });
});