import { bootstrapScript } from "@/lib/bootstrap-script";

export async function GET() {
  const url = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  return new Response(bootstrapScript(url), {
    headers: { "content-type": "text/x-shellscript; charset=utf-8" },
  });
}
