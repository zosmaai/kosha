import { randomUUID } from "node:crypto";
import type pg from "pg";

export class UserInputError extends Error {}
export class DuplicateUserError extends Error {}

export interface NewUserInput {
  email: string;
  name: string;
  entity: string;
}

export interface CreatedUser {
  id: string;
  name: string;
  email: string;
  entity: string;
  createdAt: Date;
}

const ENTITY_RE = /^[a-z0-9][a-z0-9-]*$/;
function isEmail(value: string): boolean {
  if (/\s/.test(value)) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const domain = value.slice(at + 1);
  const dot = domain.indexOf(".");
  return dot > 0 && dot < domain.length - 1;
}

export function validateNewUser(
  input: NewUserInput,
  opts: { allowedDomains: string[]; agentNames: string[] },
): NewUserInput {
  const email = (input.email ?? "").trim().toLowerCase();
  const name = (input.name ?? "").trim();
  const entity = (input.entity ?? "").trim().toLowerCase();

  if (!isEmail(email)) throw new UserInputError("email is not well formed");
  const domain = email.split("@")[1];
  const allowed = opts.allowedDomains.map((d) => d.toLowerCase());
  if (allowed.length > 0 && !allowed.includes(domain)) {
    throw new UserInputError(`email ${domain} is outside the allowed domains: ${allowed.join(", ")}`);
  }
  if (!name) throw new UserInputError("name is empty");
  if (!ENTITY_RE.test(entity)) throw new UserInputError("entity must match ^[a-z0-9][a-z0-9-]*$");
  const agents = opts.agentNames.map((a) => a.trim().toLowerCase().replace(/\s+/g, "-"));
  if (agents.includes(entity)) throw new UserInputError(`${entity} is a configured agent name`);
  return { email, name, entity };
}

export async function createUser(
  pool: Pick<pg.Pool, "query">,
  input: NewUserInput,
  opts: { allowedDomains: string[]; agentNames: string[] },
): Promise<CreatedUser> {
  const clean = validateNewUser(input, opts);
  const now = new Date();
  try {
    const { rows } = await pool.query<CreatedUser>(
      `INSERT INTO "user" (id, name, email, "emailVerified", entity, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $6)
       RETURNING id, name, email, entity, "createdAt"`,
      [randomUUID(), clean.name, clean.email, true, clean.entity, now],
    );
    return rows[0];
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      throw new DuplicateUserError("a user with that email or entity already exists");
    }
    throw error;
  }
}