import { cn } from '#ui/styling/index';

/** A run's ticket: a card id, or a forge issue as `owner/repository#number`. */
export type TicketProps = {
  /** The ticket id as the tracker names it, or already shortened by the caller. */
  id: string;
  /** Where the ticket opens, in a new tab; without it the ticket is plain text. */
  href?: string | undefined;
  className?: string | undefined;
};

const ISSUE = /^[^/\s]+\/([^#\s]+)(#\d+)$/;

/**
 * A ticket on one line: a forge issue shows its repository, cut short when it must be, and its number, never cut; the whole id is the tooltip. With an address it is a link that opens the tracker in a new tab, above the row's own click.
 * @param props The ticket and where it opens.
 * @returns The ticket label, or its link.
 */
export const Ticket = ({ id, href, className }: TicketProps) => {
  const issue = ISSUE.exec(id);
  const look = cn(
    'inline-flex min-w-0 max-w-full whitespace-nowrap font-mono text-meta text-muted',
    className,
  );
  const words =
    issue === null ? (
      <span className="truncate">{id}</span>
    ) : (
      <>
        <span className="truncate">{issue[1]}</span>
        <span className="shrink-0">{issue[2]}</span>
      </>
    );
  return href === undefined ? (
    <span title={id} className={look}>
      {words}
    </span>
  ) : (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={`Open ${id} in a new tab`}
      className={cn(
        look,
        'relative z-1 rounded-[4px] no-underline outline-none hover-fine:hover:text-ink hover-fine:hover:underline focus-visible:ring-2 focus-visible:ring-focus',
      )}
    >
      {words}
    </a>
  );
};
