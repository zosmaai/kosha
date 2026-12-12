import { DuplicateUserError, UserInputError } from "./users";
import { BadInput } from "./validate";

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/** Maps our error types to the statuses the spec promises. */
export function errorResponse(error: unknown): Response {
  if (error instanceof BadInput || error instanceof UserInputError) return json({ error: error.message }, 400);
  if (error instanceof DuplicateUserError) return json({ error: error.message }, 409);
  // Never echo internal text (DSN, SQL, LLM endpoint) to callers.
  console.error(error);
  return json({ error: "internal error" }, 500);
}