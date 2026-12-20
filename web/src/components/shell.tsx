"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Brand } from "@/components/brand";
import { cn } from "cn";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { Menu } from "lucide-react";
import type { CurrentUser } from "@/lib/session";

const nav = [
  { href: "/graph", label: "Overview", hint: "Graph and counts" },
  { href: "/memories", label: "Memories", hint: "Recall and write" },
  { href: "/users", label: "People", hint: "Who can sign in" },
  { href: "/sources", label: "Sources", hint: "What kosha pulls" },
  { href: "/backup", label: "Backup", hint: "Schedule, retention, restore" },
  { href: "/settings", label: "Settings", hint: "Recall and judge knobs" },
  { href: "/setup", label: "Connect", hint: "MCP and session upload" },
];

function NavList({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col">
      {nav.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            onClick={onNavigate}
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
  );
}

function UserBlock({ user, initials }: { user: CurrentUser; initials: string }) {
  return (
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
  );
}

export function Shell({ user, children }: { user: CurrentUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);
  // Close the mobile drawer when the viewport crosses to desktop — the drawer
  // subtree is md:hidden, so state and render would otherwise disagree.
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = () => {
      if (mq.matches) setNavOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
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
          <NavList pathname={pathname} />
        </div>

        <UserBlock user={user} initials={initials} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-sidebar-border bg-sidebar px-4 py-2.5 md:hidden">
          <Drawer side="start" open={navOpen} onOpenChange={setNavOpen}>
            <DrawerTrigger
              aria-label="Open navigation"
              className="rounded-md p-1.5 text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
            >
              <Menu className="size-4" aria-hidden="true" />
            </DrawerTrigger>
            <DrawerBackdrop className="bg-black/40" />
            <DrawerContent className="flex h-dvh w-[232px] flex-col justify-between overflow-y-auto border-r border-sidebar-border border-y-0 border-l-0 bg-sidebar px-3 py-5 shadow-none">
              <DrawerTitle className="sr-only">Navigation</DrawerTitle>
              <div>
                <Link href="/graph" className="block px-2 pt-1" onClick={() => setNavOpen(false)}>
                  <Brand dark />
                </Link>
                <p className="mt-8 mb-1.5 px-2.5 text-[9px] font-medium tracking-[0.24em] text-sidebar-foreground/35 uppercase">
                  Workspace
                </p>
                <NavList pathname={pathname} onNavigate={() => setNavOpen(false)} />
              </div>
              <UserBlock user={user} initials={initials} />
            </DrawerContent>
          </Drawer>
          <Link href="/graph" className="shrink-0">
            <Brand dark />
          </Link>
        </div>
        <main className="w-full flex-1 px-4 py-5 sm:px-7 sm:py-7 lg:px-9">{children}</main>
      </div>
    </div>
  );
}
