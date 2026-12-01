import { type ReactNode, useState } from 'react';
import { cn } from '#ui/styling/index';
import { followLink, resolveHref } from './links';
import type { ScreenCell, ScreenContext, ScreenTone } from './types';

const DAY_MS = 86_400_000;

const CLOCK = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const FULL = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeStyle: 'short' });

const sameDay = (one: Date, two: Date) => one.toDateString() === two.toDateString();

/**
 * Writes a moment in the viewer's own zone, as lists read it: "Today 14:20", "Yesterday 09:15", "Nov 26 11:40", with the year when it is not this year's.
 * @param at An ISO time with its offset.
 * @param now The moment the page is drawn.
 * @returns The words.
 */
export const timeText = (at: string, now: Date): string => {
  const moment = new Date(at);
  const clock = CLOCK.format(moment);
  if (sameDay(moment, now)) return `Today ${clock}`;
  if (sameDay(moment, new Date(now.getTime() - DAY_MS))) return `Yesterday ${clock}`;
  const date = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(moment.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(moment);
  return `${date} ${clock}`;
};

const TONES = {
  muted: 'bg-wash text-text',
  run: 'bg-run-soft text-run',
  wait: 'bg-wait-soft text-wait',
  ok: 'bg-ok-soft text-ok',
  bad: 'bg-bad-soft text-bad',
} as const satisfies Record<ScreenTone, string>;

/** A small status chip in a tone, as a table cell or a rail value shows it. */
const ToneChip = ({ text, tone }: { text: string; tone: ScreenTone }) => (
  <span
    className={cn(
      'inline-block h-[18px] max-w-full shrink-0 truncate rounded-chip px-[5px] align-middle text-[11px] leading-[18px] font-medium',
      TONES[tone],
    )}
  >
    {text}
  </span>
);

/** A link of a screen: in-app links go through the router, outside ones open in a new tab. */
export const ScreenLink = ({
  href,
  context,
  className,
  children,
}: {
  href: string;
  context: ScreenContext;
  className?: string | undefined;
  children: ReactNode;
}) => (
  <a
    href={resolveHref(href, context.query)}
    {...(href.startsWith('https://') ? { target: '_blank', rel: 'noreferrer' } : {})}
    onClick={(event) => {
      followLink(event, href, context);
    }}
    className={cn(
      'relative z-1 rounded-[4px] text-ink no-underline outline-none hover-fine:hover:underline focus-visible:ring-2 focus-visible:ring-focus',
      className,
    )}
  >
    {children}
  </a>
);

/**
 * A text cell's own line: its words, muted or in mono when it asks.
 * @param props The cell and whether long text wraps.
 * @returns The line.
 */
const TextLine = ({
  cell,
  wrap,
}: {
  cell: Extract<ScreenCell, { kind: 'text' }>;
  wrap: boolean;
}) => (
  <span
    className={cn(
      'min-w-0',
      wrap ? 'break-words' : 'truncate',
      cell.muted === true && 'text-muted',
      cell.mono === true && 'font-mono text-meta',
    )}
  >
    {cell.text}
  </span>
);

/** A time in the viewer's zone, read against the moment it was first drawn; the server's zone may differ, so the words may change on hydration. */
const TimeCell = ({ at }: { at: string }) => {
  const [now] = useState(() => new Date());
  return (
    <time
      dateTime={at}
      title={FULL.format(new Date(at))}
      suppressHydrationWarning
      className="whitespace-nowrap"
    >
      {timeText(at, now)}
    </time>
  );
};

/**
 * One cell of a table or one value of a rail: text, a link, a status chip or a time in the viewer's zone.
 * @param props The cell, the page's context and whether long text wraps.
 * @returns The cell's content.
 */
export const Cell = ({
  cell,
  context,
  wrap = false,
}: {
  cell: ScreenCell;
  context: ScreenContext;
  /** Long text wraps, as in a rail, in place of ending in an ellipsis. */
  wrap?: boolean | undefined;
}) => {
  switch (cell.kind) {
    case 'text':
      return cell.detail === undefined && cell.tags === undefined ? (
        <TextLine cell={cell} wrap={wrap} />
      ) : (
        <span className="flex min-w-0 flex-col gap-0.5 py-1.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <TextLine cell={cell} wrap={wrap} />
            {cell.tags?.map((tag) => (
              <ToneChip key={tag.text} text={tag.text} tone={tag.tone} />
            ))}
          </span>
          {cell.detail === undefined ? null : (
            <span className={cn('min-w-0 text-meta text-muted', wrap ? 'break-words' : 'truncate')}>
              {cell.detail}
            </span>
          )}
        </span>
      );
    case 'link':
      return (
        <ScreenLink href={cell.href} context={context} className="min-w-0 truncate">
          {cell.text}
        </ScreenLink>
      );
    case 'status':
      return <ToneChip text={cell.text} tone={cell.tone} />;
    case 'time':
      return <TimeCell at={cell.at} />;
    default:
      cell satisfies never;
      throw new Error('unreachable');
  }
};
