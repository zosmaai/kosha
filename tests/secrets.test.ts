import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret, getSecret, loadSecretsKey, SECRETS_KEY_ENV, setSecret } from "../src/secrets";
import { FakeDb } from "./fakes";

const K = Buffer.from("a".repeat(64), "hex"); // 32-byte test key

describe("secrets crypto", () => {
  it("round-trips a value and never emits plaintext", () => {
    const blob = encryptSecret(K, "sa-key-plaintext");
    expect(blob).not.toContain("sa-key-plaintext");
    expect(decryptSecret(K, blob)).toBe("sa-key-plaintext");
  });

  it("uses a fresh iv per encryption", () => {
    expect(encryptSecret(K, "same")).not.toBe(encryptSecret(K, "same"));
  });

  it("rejects a wrong key and a tampered blob", () => {
    const blob = encryptSecret(K, "value");
    expect(() => decryptSecret(randomBytes(32), blob)).toThrow();
    const tampered = blob.slice(0, -4) + (blob.endsWith("A") ? "B" : "A");
    expect(() => decryptSecret(K, tampered)).toThrow();
  });

  it("loads a 64-hex master key from env and rejects everything else", () => {
    expect(loadSecretsKey({ [SECRETS_KEY_ENV]: "ab".repeat(32) })).toHaveLength(32);
    expect(() => loadSecretsKey({})).toThrow(/KOSHA_SECRETS_KEY/);
    expect(() => loadSecretsKey({ [SECRETS_KEY_ENV]: "zz" })).toThrow(/KOSHA_SECRETS_KEY/);
    expect(() => loadSecretsKey({ [SECRETS_KEY_ENV]: "ab".repeat(31) })).toThrow(/KOSHA_SECRETS_KEY/);
  });
});

describe("secrets db accessors", () => {
  it("setSecret upserts the envelope — plaintext never appears in the recorded params", async () => {
    const db = new FakeDb();
    await setSecret(db, K, "google/service-account", "sa-key-plaintext");
    const call = db.calls[0];
    expect(call.sql).toContain("INSERT INTO secrets");
    expect(call.sql).toContain("ON CONFLICT (name) DO UPDATE");
    expect(JSON.stringify(call.params)).not.toContain("sa-key-plaintext");
  });

  it("setSecret refuses an empty value (keeps the decrypt length guard meaningful)", async () => {
    await expect(setSecret(new FakeDb(), K, "x", "")).rejects.toThrow(/empty/);
  });

  it("getSecret decrypts the row; a missing name is undefined", async () => {
    const blob = encryptSecret(K, "roundtrip-value");
    const db = new FakeDb((sql) => (sql.includes("FROM secrets") ? [{ blob }] : []));
    expect(await getSecret(db, K, "x")).toBe("roundtrip-value");
    expect(await getSecret(new FakeDb(), K, "x")).toBeUndefined();
  });
});
