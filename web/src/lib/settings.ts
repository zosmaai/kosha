import { parseRecallFusionWeights, parseRecallMinScore } from "@kosha/config";
import { SETTING_KEYS, type SettingKey } from "@kosha/settings";
import { BadInput } from "./validate";

export type SettingsPatch = Partial<Record<SettingKey, unknown | null>>;

function validateKey(key: SettingKey, value: unknown): unknown {
  switch (key) {
    case "recallMinScore":
      return parseRecallMinScore(value); // throws on bad shape
    case "recallFusionWeights":
      return parseRecallFusionWeights(value);
    case "recallRerank":
      if (typeof value !== "boolean") throw new BadInput("recallRerank must be a boolean");
      return value;
    case "decisionEndpoint":
      if (typeof value !== "string" || value.length > 200 || /\s/.test(value)) {
        throw new BadInput('decisionEndpoint must be a string of at most 200 chars without whitespace ("" disables)');
      }
      return value;
    case "accessControl":
      if (typeof value !== "boolean") throw new BadInput("accessControl must be a boolean");
      return value;
  }
}

/** Validate a PUT body: each known key gets a validated value or null (revert
 *  to the file/env default). Unknown keys are ignored; an all-unknown body is
 *  "nothing to update". Parser errors become BadInput (400). */
export function parseSettingsInput(input: unknown): SettingsPatch {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new BadInput("body must be a JSON object");
  const body = input as Record<string, unknown>;
  const patch: SettingsPatch = {};
  for (const key of SETTING_KEYS) {
    if (!(key in body)) continue;
    const value = body[key];
    if (value === null) {
      patch[key] = null;
      continue;
    }
    try {
      patch[key] = validateKey(key, value);
    } catch (error) {
      throw new BadInput(error instanceof Error ? error.message : String(error));
    }
  }
  if (Object.keys(patch).length === 0) throw new BadInput(`nothing to update (keys: ${SETTING_KEYS.join(", ")})`);
  return patch;
}
