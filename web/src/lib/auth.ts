import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { bearer, deviceAuthorization, jwt } from "better-auth/plugins";
import { accessTokenClaims } from "./mcp-claims";
import { getPool } from "./pool";

const domains = (process.env.KOSHA_ALLOWED_DOMAINS ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

// `mcp()` refuses a relative resource at import time, and web/src/lib/session.test.ts
// reaches this module through ./session with no env loaded.
const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

/** The MCP endpoint's audience. Tokens minted for anything else are rejected. */
const mcpResource = process.env.MCP_RESOURCE_URL ?? `${baseURL}/api/mcp`;

export const auth = betterAuth({
  baseURL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: getPool(),
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      disableSignUp: true,
      includeGrantedScopes: false,
      prompt: "select_account",
      ...(domains.length === 1 ? { hd: domains[0] } : {}),
    },
  },
  user: {
    additionalFields: {
      entity: { type: "string", required: true, unique: true, input: false },
    },
  },
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
  plugins: [
    bearer(),
    deviceAuthorization({ validateClient: (clientId) => clientId === "kosha-pi" }),
    jwt(),
    mcp({
      resource: mcpResource,
      loginPage: "/sign-in",
      consentPage: "/mcp-consent",
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      // opencode (and Cursor, older Claude Code) omit application_type; infer
      // native from an http loopback callback so they can register.
      clientRegistrationDefaultApplicationType: "infer",
      // The whole identity story: the token carries the entity, so no tool needs a lookup.
      customAccessTokenClaims: ({ user }) => {
        // Null for client-credentials tokens: fail closed rather than mint a subject-less token.
        if (!user) throw new Error("MCP access requires an authenticated user");
        return accessTokenClaims(user);
      },
    }),
  ],
  onAPIError: { errorURL: "/" },
});

export { mcpResource };