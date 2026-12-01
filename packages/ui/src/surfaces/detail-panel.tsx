import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '#ui/button/index';
import { Cancel01Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';

const EXIT_MS = 200;

/** The shell every right-hand panel shares: a card beside the page that covers the page where the app shell is too narrow for both, as on a phone, until it is closed. */
export const SIDE_PANEL =
  'flex w-92 min-h-0 shrink-0 flex-col overflow-hidden rounded-card bg-panel inset-ring inset-ring-line @max-xl:absolute @max-xl:inset-0 @max-xl:z-10 @max-xl:w-auto @max-xl:shadow-pop';

export type DetailPanelProps = {
  open: boolean;
  onClose: () => void;
  /** Names the panel for screen readers, e.g. "Step details". */
  label: string;
  /** The step's kind tile. */
  tile: ReactNode;
  title: ReactNode;
  sub?: ReactNode | undefined;
  /** Usually a `StatusChip`. */
  status?: ReactNode | undefined;
  closeLabel?: string | undefined;
  children?: ReactNode | undefined;
  className?: string | undefined;
};

/** The right-hand panel beside a page, in the shared shell: arrives in 420ms, leaves in 200ms. */
export const DetailPanel = ({
  open,
  onClose,
  label,
  tile,
  title,
  sub,
  status,
  closeLabel = 'Close details',
  children,
  className,
}: DetailPanelProps) => {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);

  useEffect(() => {
    if (open) return undefined;
    const timer = setTimeout(() => {
      setPresent(false);
    }, EXIT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [open]);

  if (!present) return null;
  return (
    <aside
      aria-label={label}
      data-closing={!open || undefined}
      className={cn(
        SIDE_PANEL,
        'transition-[opacity,translate] duration-420 ease-arrive motion-reduce:transition-none',
        'starting:translate-x-3 starting:opacity-0',
        'data-[closing]:pointer-events-none data-[closing]:translate-x-3 data-[closing]:opacity-0 data-[closing]:duration-200 data-[closing]:ease-in',
        className,
      )}
    >
      <header className="flex h-15 shrink-0 items-center gap-2.5 ps-4 pe-2">
        {tile}
        <div className="min-w-0 flex-1">
          <h2 className="m-0 truncate text-body leading-[18px] font-medium text-ink">{title}</h2>
          {sub === undefined ? null : <p className="m-0 truncate text-meta text-muted">{sub}</p>}
        </div>
        {status}
        <Button
          variant="quiet"
          iconOnly={{ label: closeLabel }}
          startIcon={<Icon icon={Cancel01Icon} size={16} />}
          onClick={onClose}
        />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-2 pb-6">
        {children}
      </div>
    </aside>
  );
};
