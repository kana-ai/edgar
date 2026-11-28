import { Button } from '#ui/button/index';
import { cn } from '#ui/styling/index';

export type LoadMoreProps = {
  /** What the button says: "Load more" for the next page in place, or where all of it is, e.g. "See all in Runs". */
  label?: string | undefined;
  /** How much is shown so far, e.g. "50 of 120 files". */
  note?: string | undefined;
  /** The next page is on its way: the label hides behind a spinner and a second click does nothing. */
  busy?: boolean | undefined;
  onLoad: () => void;
  className?: string | undefined;
};

/** The row under a list's first page: loads the next page in place, or opens the whole list. */
export const LoadMore = ({
  label = 'Load more',
  note,
  busy = false,
  onLoad,
  className,
}: LoadMoreProps) => (
  <div className={cn('flex h-9 items-center gap-2 px-2.5', className)}>
    <Button variant="quiet" busy={busy} onClick={onLoad} className="-ms-2.5">
      {label}
    </Button>
    {note === undefined ? null : <span className="text-meta text-muted tabular-nums">{note}</span>}
  </div>
);
