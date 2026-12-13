import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Brand, Star } from "@/components/brand";
import { SignInButton } from "@/components/sign-in-button";
import { auth } from "@/lib/auth";
import { safePath } from "@/lib/paths";

const claims = [
  "Facts, lessons and how-to that outlive any one chat.",
  "One store shared by the people and the agents that work here.",
  "Curated by hand, superseded instead of deleted.",
];

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ callbackURL?: string; error?: string }>;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  const { callbackURL, error } = await searchParams;
  if (session) redirect(safePath(callbackURL) ?? "/graph");

  return (
    <main className="grid min-h-dvh lg:grid-cols-[1.15fr_1fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden border-r border-border bg-sidebar p-12 lg:flex">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.055]"
          style={{
            backgroundImage:
              "linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
            backgroundSize: "56px 56px",
          }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -top-52 left-1/3 size-[620px] rounded-full blur-3xl"
          style={{ background: "radial-gradient(circle, oklch(0.812 0.104 82 / 0.22) 0%, transparent 68%)" }}
        />
        <Brand dark className="relative" />

        <div className="relative max-w-[30rem]">
          <p className="mb-6 flex items-center gap-2.5 text-[9.5px] font-medium tracking-[0.26em] text-primary uppercase">
            <span className="h-px w-8 bg-primary/60" />
            Company memory
          </p>
          <h1 className="font-display text-[54px] leading-[1.02] tracking-tight text-balance">
            What the company knows, kept where its agents can reach it.
          </h1>
          <ul className="mt-10 space-y-4">
            {claims.map((claim) => (
              <li key={claim} className="flex items-start gap-3 text-[13px] leading-relaxed text-sidebar-foreground/60">
                <Star className="mt-[3px] size-2.5 shrink-0 text-primary/80" />
                {claim}
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-[9.5px] tracking-[0.22em] text-sidebar-foreground/25 uppercase">
          Internal · Zosma AI · Tailscale only
        </p>
      </section>

      <section className="relative flex items-center justify-center px-6 py-16">
        <div className="w-full max-w-[330px]">
          <Brand className="mb-12 lg:hidden" />
          <h2 className="font-display text-[40px] leading-none tracking-tight">Sign in</h2>
          <p className="mt-3 text-[12.5px] leading-relaxed text-muted-foreground">
            Use your work Google account. Access is limited to people an admin has already added.
          </p>
          {error ? (
            <p className="mt-6 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-[12px] leading-relaxed text-destructive">
              {error === "signup_disabled"
                ? "That account is not on the list yet — ask an admin to add you."
                : `Sign-in was refused: ${error}`}
            </p>
          ) : null}
          <div className="mt-7">
            <SignInButton callbackURL={safePath(callbackURL) ?? "/graph"} />
          </div>
          <p className="mt-7 border-t border-border pt-5 text-[10.5px] leading-relaxed text-muted-foreground/60">
            The session lives on this server, not in a shared vault. Nothing is sent anywhere except to Google
            and to the machine you are signing in to.
          </p>
        </div>
      </section>
    </main>
  );
}
