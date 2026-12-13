import { betterAuth } from "better-auth";
import { bearer, deviceAuthorization } from "better-auth/plugins";
import { getPool } from "./pool";

const domains = (process.env.KOSHA_ALLOWED_DOMAINS ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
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
  plugins: [bearer(), deviceAuthorization({ validateClient: (clientId) => clientId === "kosha-pi" })],
  onAPIError: { errorURL: "/" },
});