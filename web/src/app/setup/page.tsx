import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { SetupPanel } from "@/components/setup-panel";
import { Shell } from "@/components/shell";
import { getUser } from "@/lib/session";

export default async function SetupPage() {
  const user = await getUser(await headers());
  if (!user) redirect("/?callbackURL=/setup");
  const hostUrl = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  return (
    <Shell user={user}>
      <PageHeader
        title="Set up your machine"
        description="Connect the kosha MCP server and, if you want, upload your session history. One paste, no SSH."
      />
      <SetupPanel mcpUrl={`${hostUrl}/api/mcp`} hostUrl={hostUrl} />
    </Shell>
  );
}
