import { cn } from "cn";

/** Zosma is Delta Leonis — the four-point star is the mark. */
export function Star({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("size-4", className)} fill="currentColor">
      <path d="M12 1.5 14.7 9.3 22.5 12 14.7 14.7 12 22.5 9.3 14.7 1.5 12 9.3 9.3Z" />
    </svg>
  );
}

export function Brand({ className, dark = false }: { className?: string; dark?: boolean }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <span
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-lg",
          dark
            ? "bg-sidebar-primary/20 text-sidebar-primary ring-1 ring-sidebar-border"
            : "bg-primary text-primary-foreground",
        )}
      >
        <Star className="size-[18px]" />
      </span>
      <span className="flex flex-col leading-none">
        <span className="font-display text-[22px] tracking-tight">kosha</span>
        <span
          className={cn(
            "mt-1 text-[9px] font-medium tracking-[0.28em] uppercase",
            dark ? "text-sidebar-foreground/50" : "text-muted-foreground",
          )}
        >
          Zosma AI
        </span>
      </span>
    </div>
  );
}
