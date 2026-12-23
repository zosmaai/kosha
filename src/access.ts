/** Who is asking, resolved by the web layer once per request. The core never
 *  reads settings or env itself. */
export interface ViewerScope {
  /** True when access control is enabled; false = no predicate anywhere. */
  gated: boolean;
  /** Normalized entity name of the caller; their own memory is always visible. */
  callerEntity: string;
  isAdmin: boolean;
}

/**
 * SQL fragment + params that hide `restricted` entities from non-admins.
 * Empty when scope is absent or gating is off, so call sites behave exactly
 * as before governance. `alias` is the entities alias in the query;
 * `startIndex` is the first free $n for the two params.
 */
export function visibilityClause(
  scope: ViewerScope | undefined,
  alias: string,
  startIndex: number,
): { sql: string; params: unknown[] } {
  if (!scope || !scope.gated) return { sql: "", params: [] };
  return {
    sql: `(${alias}.visibility = 'public' OR ${alias}.name = $${startIndex} OR $${startIndex + 1}::boolean)`,
    params: [scope.callerEntity, scope.isAdmin],
  };
}

/**
 * Strict admin gate for governance: the email must be listed in
 * KOSHA_ADMIN_EMAILS; unset/empty means NO admins (fail-closed). Deliberately
 * NOT web/src/lib/admin.ts isAdmin, which is fail-open (unset = any signed-in
 * user) — reusing it would fail governance open exactly when prod is
 * unconfigured.
 */
export function strictIsAdmin(email: string | undefined, adminEmails: string): boolean {
  if (!email) return false;
  const allow = adminEmails
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return allow.includes(email.toLowerCase());
}
