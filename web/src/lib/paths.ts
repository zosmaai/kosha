export function safePath(value: string | undefined): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  // Browsers fold `\` to `/`, so `/?callbackURL=/\evil.com` is a protocol-relative redirect.
  if (new URL(value, "http://x").origin !== "http://x") return null;
  return value;
}