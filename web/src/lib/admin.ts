/** KOSHA_ADMIN_EMAILS gate (comma-separated, case-insensitive). Unset = any
 *  signed-in user (single-box default); the CLI `sources` command remains the
 *  local-admin fallback. */
export function isAdmin(user: { email: string } | null, env: Record<string, string | undefined> = process.env): boolean {
  if (!user) return false;
  const allow = (env.KOSHA_ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allow.length === 0) return true;
  return allow.includes(user.email.toLowerCase());
}