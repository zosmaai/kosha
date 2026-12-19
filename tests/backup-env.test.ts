import { describe, expect, it } from "vitest";
import { buildWalgEnv, parseDestination } from "../src/backup/env";

describe("parseDestination", () => {
  it("accepts a file destination", () => {
    expect(parseDestination(JSON.stringify({ type: "file", prefix: "/backups/kosha" }))).toEqual({
      type: "file",
      prefix: "/backups/kosha",
    });
  });

  it("accepts an s3 destination with optionals", () => {
    const dest = parseDestination(
      JSON.stringify({
        type: "s3",
        prefix: "s3://bucket/kosha",
        accessKeyId: "ak",
        secretAccessKey: "sk",
        endpoint: "https://minio.local",
        forcePathStyle: true,
      }),
    );
    expect(dest.forcePathStyle).toBe(true);
    expect(dest.endpoint).toBe("https://minio.local");
  });

  it("rejects bad shapes", () => {
    expect(() => parseDestination("not json")).toThrow(/not valid JSON/);
    expect(() => parseDestination(JSON.stringify({ type: "gcs", prefix: "x" }))).toThrow(/type/);
    expect(() => parseDestination(JSON.stringify({ type: "file" }))).toThrow(/prefix/);
    expect(() => parseDestination(JSON.stringify({ type: "s3", prefix: "s3://b/k" }))).toThrow(/accessKeyId/);
    expect(() =>
      parseDestination(JSON.stringify({ type: "s3", prefix: "/local/path", accessKeyId: "a", secretAccessKey: "s" })),
    ).toThrow(/s3:\/\//);
  });
});

describe("buildWalgEnv", () => {
  it("maps file destinations to WALG_FILE_PREFIX", () => {
    expect(buildWalgEnv({ type: "file", prefix: "/backups/kosha" })).toEqual({
      WALG_FILE_PREFIX: "/backups/kosha",
    });
  });

  it("maps s3 destinations to WALG_S3_PREFIX + AWS creds, optionals only when set", () => {
    expect(
      buildWalgEnv({ type: "s3", prefix: "s3://b/k", accessKeyId: "ak", secretAccessKey: "sk" }),
    ).toEqual({
      WALG_S3_PREFIX: "s3://b/k",
      AWS_ACCESS_KEY_ID: "ak",
      AWS_SECRET_ACCESS_KEY: "sk",
    });
    expect(
      buildWalgEnv({
        type: "s3",
        prefix: "s3://b/k",
        accessKeyId: "ak",
        secretAccessKey: "sk",
        endpoint: "https://e",
        forcePathStyle: true,
      }),
    ).toMatchObject({ AWS_ENDPOINT: "https://e", AWS_S3_FORCE_PATH_STYLE: "true" });
  });
});