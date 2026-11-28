import { DiffBody } from '#ui/data-display/index';
import { cn } from '#ui/styling/index';
import type { FileDiff } from './diff-lines';

export type FileDiffViewProps = {
  diff: FileDiff;
  /** The file name over the lines with its counts; left out, the lines stand alone. */
  file?: string | undefined;
  className?: string | undefined;
};

/** A file's changed lines with line numbers, the way the CLI shows a diff. */
export const FileDiffView = ({ diff, file, className }: FileDiffViewProps) => (
  <figure
    className={cn(
      'm-0 overflow-hidden rounded-[10px] font-mono text-meta leading-5 ring-1 ring-line ring-inset',
      className,
    )}
  >
    {file === undefined ? null : (
      <figcaption className="flex h-8 items-center gap-2 border-b border-line px-2.5 text-meta text-ink tabular-nums">
        <span className="min-w-0 flex-1 truncate">{file}</span>
        <span className="flex gap-2 font-sans font-medium">
          <span className="text-add">{`+${diff.added}`}</span>
          {diff.removed > 0 ? <span className="text-del">{`−${diff.removed}`}</span> : null}
        </span>
      </figcaption>
    )}
    <DiffBody lines={diff.lines} />
  </figure>
);
