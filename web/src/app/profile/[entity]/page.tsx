import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { Card } from "@/components/ui/card";
import { profile } from "@kosha/profile";
import { koshaDeps } from "@/lib/kosha";
import { getUser } from "@/lib/session";
import { viewerScope } from "@/lib/access";

export default async function ProfilePage({ params }: { params: Promise<{ entity: string }> }) {
  const user = await getUser(await headers());
  const { entity } = await params;
  if (!user) redirect(`/?callbackURL=/profile/${encodeURIComponent(entity)}`);
  const { db } = koshaDeps();
  const scope = await viewerScope(db, user);
  const result = await profile({ db }, { entity, scope });
  return (
    <Shell user={user}>
      <h1 className="mb-4 text-xl font-semibold">{result.entity}</h1>
      <div className="grid gap-4 md:grid-cols-3">
        {(["fact", "lesson", "howto"] as const).map((category) => (
          <Card key={category} className="p-4">
            <h2 className="mb-2 text-sm font-medium">{category}</h2>
            <ul className="space-y-2 text-sm">
              {result.entries
                .filter((entry) => entry.category === category)
                .map((entry) => (
                  <li key={entry.id}>{entry.content}</li>
                ))}
            </ul>
          </Card>
        ))}
      </div>
    </Shell>
  );
}