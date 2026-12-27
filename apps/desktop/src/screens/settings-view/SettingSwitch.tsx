import { useId, type ReactNode } from 'react';
import { cn } from '@ownshell/ui';

interface Props {
  title: string;
  description: ReactNode;
  checked: boolean;
  onChange: (enabled: boolean) => void;
}

export function SettingSwitch({ title, description, checked, onChange }: Props) {
  const hint = useId();
  return (
    <div className="flex items-center justify-between gap-6 py-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <div id={hint} className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {description}
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        aria-describedby={hint}
        onClick={() => onChange(!checked)}
        className={cn(
          'inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          checked
            ? 'bg-primary'
            : 'bg-muted-foreground/35 ring-1 ring-inset ring-muted-foreground/50'
        )}
      >
        <span
          className={cn(
            'size-4 rounded-full bg-white shadow-sm transition-transform',
            checked ? 'translate-x-[1.125rem]' : 'translate-x-0.5'
          )}
        />
      </button>
    </div>
  );
}
