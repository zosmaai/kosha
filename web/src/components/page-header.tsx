export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="mb-3 flex items-center gap-2 text-[9px] font-medium tracking-[0.24em] text-primary uppercase">
          <span className="inline-block h-px w-6 bg-primary/50" />
          Zosma AI · Company memory
        </p>
        <h1 className="font-display text-[42px] leading-[0.95] tracking-tight">{title}</h1>
        {description ? (
          <p className="mt-3 max-w-xl text-[13px] leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children ? <div className="flex items-center gap-2 pb-1">{children}</div> : null}
    </header>
  );
}
