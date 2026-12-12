import Link from "next/link";
import type { CurrentUser } from "@/lib/session";

const links = [
  { href: "/graph", label: "Graph" },
  { href: "/memories", label: "Memories" },
  { href: "/users", label: "People" },
];

export function Shell({ user, children }: { user: CurrentUser; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-6 p-6">
      <header className="flex items-center justify-between gap-4">
        <nav className="flex gap-4 text-sm">
          {links.map((link) => (
            <Link key={link.href} href={link.href} className="hover:underline">
              {link.label}
            </Link>
          ))}
        </nav>
        <span className="text-muted-foreground text-xs">
          {user.name} · {user.entity}
        </span>
      </header>
      <main className="flex-1">{children}</main>
    </div>
  );
}