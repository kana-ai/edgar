import { ScrollArea } from '@base-ui/react/scroll-area';
import { cn } from '#ui/styling/index';

export type DiffLine = { kind: 'context' | 'add' | 'remove'; number: number; text: string };

const LINE = {
  context: { sign: ' ', said: '', className: 'text-text' },
  add: { sign: '+', said: 'Added: ', className: 'bg-add-soft text-add' },
  remove: { sign: '−', said: 'Removed: ', className: 'bg-del-soft text-del' },
} as const satisfies Record<DiffLine['kind'], { sign: string; said: string; className: string }>;

const BAR =
  'absolute flex opacity-0 transition-opacity duration-150 data-hovering:opacity-100 data-scrolling:opacity-100';

/**
 * A diff's lines: the numbers and signs hold still at the left while the code scrolls sideways, so a long line is never cut, and the whole box scrolls down when its box is shorter than the diff.
 * The code is a tab stop only while it scrolls.
 * @param props The lines, and classes for the box, such as `min-h-0 flex-1` to fill a column and scroll inside it.
 * @returns The diff.
 */
export const DiffBody = ({
  lines,
  className,
}: {
  lines: readonly DiffLine[];
  className?: string | undefined;
}) => (
  <ScrollArea.Root className={cn('relative flex min-w-0 flex-col', className)}>
    <ScrollArea.Viewport
      aria-label="Code"
      className="min-h-0 flex-1 outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
    >
      <ScrollArea.Content>
        <div className="flex w-max min-w-full">
          <div aria-hidden="true" className="sticky start-0 z-1 shrink-0 bg-panel tabular-nums">
            {lines.map((line, i) => (
              <div
                key={`${i}-${line.number}`}
                className={cn('grid h-5 grid-cols-[28px_14px]', LINE[line.kind].className)}
              >
                <span className="pe-1.5 text-end text-muted">{line.number}</span>
                <span>{LINE[line.kind].sign}</span>
              </div>
            ))}
          </div>
          <div className="flex-1">
            {lines.map((line, i) => (
              <div
                key={`${i}-${line.number}`}
                data-kind={line.kind}
                className={cn('h-5 pe-2.5 whitespace-pre', LINE[line.kind].className)}
              >
                <span className="sr-only">{LINE[line.kind].said}</span>
                <span>{line.text}</span>
              </div>
            ))}
          </div>
        </div>
      </ScrollArea.Content>
    </ScrollArea.Viewport>
    <ScrollArea.Scrollbar
      orientation="vertical"
      className={cn(BAR, 'inset-y-0 end-0 w-1.5 py-0.5 pe-0.5')}
    >
      <ScrollArea.Thumb className="w-full rounded-full bg-muted/50" />
    </ScrollArea.Scrollbar>
    <ScrollArea.Scrollbar
      orientation="horizontal"
      className={cn(BAR, 'inset-x-0 bottom-0 h-1.5 px-0.5 pb-0.5')}
    >
      <ScrollArea.Thumb className="h-full rounded-full bg-muted/50" />
    </ScrollArea.Scrollbar>
  </ScrollArea.Root>
);
