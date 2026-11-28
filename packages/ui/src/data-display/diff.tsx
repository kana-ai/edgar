import { ScrollArea } from '@base-ui/react/scroll-area';
import { cn } from '#ui/styling/index';

export type DiffLine = { kind: 'context' | 'add' | 'remove'; number: number; text: string };

const LINE = {
  context: { sign: ' ', said: '', className: 'text-text' },
  add: { sign: '+', said: 'Added: ', className: 'bg-add-soft text-add' },
  remove: { sign: '−', said: 'Removed: ', className: 'bg-del-soft text-del' },
} as const satisfies Record<DiffLine['kind'], { sign: string; said: string; className: string }>;

/**
 * A diff's lines: the numbers and signs hold still while only the code scrolls sideways, so a long line is never cut.
 * The code is a tab stop only while it is wider than its box.
 */
export const DiffBody = ({ lines }: { lines: readonly DiffLine[] }) => (
  <div className="flex">
    <div aria-hidden="true" className="shrink-0 tabular-nums">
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
    <ScrollArea.Root className="relative min-w-0 flex-1">
      <ScrollArea.Viewport
        aria-label="Code"
        className="outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
      >
        <ScrollArea.Content>
          <div className="w-max min-w-full">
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
        </ScrollArea.Content>
      </ScrollArea.Viewport>
      <ScrollArea.Scrollbar
        orientation="horizontal"
        className="absolute inset-x-0 bottom-0 flex h-1.5 px-0.5 pb-0.5 opacity-0 transition-opacity duration-150 data-hovering:opacity-100 data-scrolling:opacity-100"
      >
        <ScrollArea.Thumb className="h-full rounded-full bg-muted/50" />
      </ScrollArea.Scrollbar>
    </ScrollArea.Root>
  </div>
);
