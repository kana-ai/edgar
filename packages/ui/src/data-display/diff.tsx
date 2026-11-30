import { cn } from '#ui/styling/index';
import { CodeScroll } from './code-well';

export type DiffLine = { kind: 'context' | 'add' | 'remove'; number: number; text: string };

const LINE = {
  context: { sign: ' ', said: '', className: 'text-text' },
  add: { sign: '+', said: 'Added: ', className: 'bg-add-soft text-add' },
  remove: { sign: '−', said: 'Removed: ', className: 'bg-del-soft text-del' },
} as const satisfies Record<DiffLine['kind'], { sign: string; said: string; className: string }>;

/**
 * A diff's lines in the house code scroller: the numbers and signs hold still at the left while the code scrolls sideways, so a long line is never cut, and the code scrolls down when its box is shorter than the diff.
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
  <CodeScroll
    label="Code"
    className={cn('flex min-w-0 flex-col', className)}
    viewportClassName="min-h-0 flex-1"
  >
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
  </CodeScroll>
);
