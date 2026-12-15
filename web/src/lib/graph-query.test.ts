import { describe, expect, it } from "vitest";
import { parseGraphQuery, perEntityCap } from "./graph-query";
import { BadInput } from "./validate";

const id = "e569502f-7d5d-4ac4-a160-9091a754c804";
const q = (s: string) => parseGraphQuery(new URLSearchParams(s));

describe("parseGraphQuery", () => {
  it("defaults to every entity, active only, 1500 memories", () => {
    expect(q("")).toEqual({ entities: null, limit: 1500, activeOnly: true });
  });

  it("reads entity ids, limit and the active flag", () => {
    expect(q(`entities=${id},${id}&limit=300&active=0`)).toEqual({ entities: [id, id], limit: 300, activeOnly: false });
  });

  it("rejects ids that are not uuids and clamps the limit", () => {
    expect(() => q("entities=1;drop table memories")).toThrow(BadInput);
    expect(q("limit=999999").limit).toBe(4000);
    expect(q("limit=-4").limit).toBe(1500);
  });
});

describe("perEntityCap", () => {
  it("splits the budget but never starves an entity", () => {
    expect(perEntityCap(1500, 3)).toBe(500);
    expect(perEntityCap(1500, 100)).toBe(50);
    expect(perEntityCap(1500, 0)).toBe(1500);
  });
});
