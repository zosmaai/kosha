"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Brand } from "@/components/brand";
import { cn } from "cn";
import type { CurrentUser } from "@/lib/session";

const nav = [
  { href: "/graph", label: "Overview", hint: "Graph and counts" },
  { href: "/memories", label: "Memories", hint: "Recall and write" },
  { href: "/users", label: "People", hint: "Who can sign in" },
  { href: "/setup", label: "Connect", hint: "MCP and session upload" },
];

export function Shell({ user, children }: { user: CurrentUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const initials = (user.name || user.email || "?")
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-[232px] shrink-0 flex-col justify-between border-r border-sidebar-border bg-sidebar px-3 py-5 md:flex">
        <div>
          <Link href="/graph" className="block px-2 pt-1">
            <Brand dark />
          </Link>

          <p className="mt-8 mb-1.5 px-2.5 text-[9px] font-medium tracking-[0.24em] text-sidebar-foreground/35 uppercase">
            Workspace
          </p>
          <nav className="flex flex-col">
            {nav.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "group relative flex flex-col gap-0.5 rounded-md px-2.5 py-2 transition-colors",
                    active
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "text-sidebar-foreground/55 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "absolute top-1/2 -left-3 h-5 w-[2px] -translate-y-1/2 rounded-full bg-sidebar-primary transition-opacity",
                      active ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <span className={cn("text-[13px]", active && "font-medium")}>{item.label}</span>
                  <span className="text-[10.5px] text-sidebar-foreground/30">{item.hint}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-sidebar-border pt-3">
          <div className="flex items-center gap-2.5 px-1.5 py-1">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sidebar-primary/12 text-[10.5px] font-medium tracking-wide text-sidebar-primary ring-1 ring-sidebar-primary/25">
              {initials}
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-[12px] font-medium">{user.name || user.email}</span>
              <span className="mt-0.5 block truncate text-[10.5px] text-sidebar-foreground/35">
                {user.entity}
              </span>
            </span>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-4 overflow-x-auto border-b border-sidebar-border bg-sidebar px-4 py-2.5 md:hidden">
          <Link href="/graph" className="shrink-0">
            <Brand dark />
          </Link>
          <nav className="flex items-center gap-1">
            {nav.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-[12px] whitespace-nowrap transition-colors",
                    active ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-sidebar-foreground/60",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>
        <main className="w-full flex-1 px-4 py-5 sm:px-7 sm:py-7 lg:px-9">{children}</main>
      </div>
    </div>
  );
}
