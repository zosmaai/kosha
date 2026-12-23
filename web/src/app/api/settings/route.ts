import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { isAdmin } from "@/lib/admin";
import { strictIsAdmin } from "@kosha/access";
import { parseSettingsInput } from "@/lib/settings";
import { deleteSetting, getSettings, setSettings, type SettingKey } from "@kosha/settings";

export async function GET() {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { db, cfg } = koshaDeps();
    return json({
      settings: await getSettings(db),
      defaults: {
        recallMinScore: cfg.recallMinScore,
        recallFusionWeights: cfg.recallFusionWeights,
        recallRerank: cfg.recallRerank ?? null,
        decisionEndpoint: cfg.decisionEndpoint ?? "",
        accessControl: false,
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  if (!isAdmin(user)) return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
  try {
    const patch = parseSettingsInput(await request.json());
    // Governance kill-switch: STRICT admin gate — not the fail-open isAdmin
    // above (unset KOSHA_ADMIN_EMAILS would let any signed-in member toggle it).
    if ("accessControl" in patch && !strictIsAdmin(user.email, process.env.KOSHA_ADMIN_EMAILS ?? "")) {
      return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
    }
    const { db } = koshaDeps();
    for (const [key, value] of Object.entries(patch) as [SettingKey, unknown | null][]) {
      if (value === null) await deleteSetting(db, key);
      else await setSettings(db, { [key]: value });
    }
    return json({ settings: await getSettings(db) });
  } catch (error) {
    return errorResponse(error);
  }
}
