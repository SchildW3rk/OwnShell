import type { ReactNode } from 'react';

export function MongoPanelHeader({
  children,
  details,
}: {
  children: ReactNode;
  details: ReactNode;
}) {
  return (
    <div className="shrink-0 border-b border-border bg-surface/50 px-3 py-2">
      <div className="flex h-8 items-center justify-between gap-2">{children}</div>
      <div className="mt-1 flex h-4 items-center gap-3 truncate text-xs text-muted-foreground">
        {details}
      </div>
    </div>
  );
}
