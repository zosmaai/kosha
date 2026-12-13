export class ClaimsError extends Error {}

export interface Caller {
  userId: string;
  entity: string;
  /** From the token; absent on a token minted before the claim existed. */
  email?: string;
}

/** The access-token claim that carries whose memory this is. Fails closed. */
export function entityClaim(user: { entity?: unknown }): string {
  if (typeof user.entity !== "string" || user.entity.trim() === "") {
    throw new ClaimsError("user has no entity");
  }
  return user.entity;
}

// The claim set Better Auth stamps on an MCP access token. Tested, because a silent failure here mints a token with no subject.
export function accessTokenClaims(user: { entity?: unknown; email?: unknown }): { entity: string; email?: string } {
  const entity = entityClaim(user);
  return typeof user.email === "string" ? { entity, email: user.email } : { entity };
}

/** Reads the verified claims `requireMcpAuth` hands the MCP route. */
export function callerFromClaims(extra: unknown): Caller {
  if (extra === null || typeof extra !== "object") throw new ClaimsError("missing MCP token claims");
  const claims = extra as { sub?: unknown };
  if (typeof claims.sub !== "string" || claims.sub === "") throw new ClaimsError("token has no subject");
  const email = (claims as { email?: unknown }).email;
  return {
    userId: claims.sub,
    entity: entityClaim(claims as { entity?: unknown }),
    ...(typeof email === "string" ? { email } : {}),
  };
}

export interface RememberTarget {
  entity: string;
  provenanceBy: string;
}

/** `entity` is whose memory it is; `by` is always the caller. The whole attribution rule. */
export function rememberTarget(caller: Caller, entity: string | undefined): RememberTarget {
  return { entity: entity ?? caller.entity, provenanceBy: caller.entity };
}