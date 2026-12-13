import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    // RFC 8414 path insertion: clients try /.well-known/<doc>/<issuer path>. Better Auth serves
    // the same documents under its own basePath, so proxy rather than duplicate the JSON.
    return [
      {
        source: "/.well-known/oauth-authorization-server/api/auth",
        destination: "/api/auth/.well-known/oauth-authorization-server",
      },
      {
        source: "/.well-known/openid-configuration/api/auth",
        destination: "/api/auth/.well-known/openid-configuration",
      },
    ];
  },
};

export default nextConfig;
