import { CodeWell } from '#ui/data-display/index';
import { Copy01Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import type { CommandLine } from './types';

const TONE = { muted: 'text-muted', bad: 'text-bad' } as const satisfies Record<
  NonNullable<CommandLine['tone']>,
  string
>;

export type CommandWellProps = {
  /** "Same as", "What edgar doctor says". */
  heading: string;
  lines: readonly CommandLine[];
  /** Copies the lines as plain text; left out, there is no Copy button. */
  onCopy?: ((text: string) => void) | undefined;
};

/** CLI text in a grey well: the command a change equals, or what edgar doctor answered. */
export const CommandWell = ({ heading, lines, onCopy }: CommandWellProps) => (
  <div>
    <div className="mb-1.5 flex items-center justify-between text-meta font-medium text-muted">
      <h3 className="m-0 text-meta font-medium">{heading}</h3>
      {onCopy === undefined ? null : (
        <button
          type="button"
          aria-label={`Copy: ${heading}`}
          onClick={() => {
            onCopy(lines.map((line) => line.text).join('\n'));
          }}
          className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] border-0 bg-transparent p-0 text-meta font-normal text-muted outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Icon icon={Copy01Icon} size={14} className="size-3" />
          Copy
        </button>
      )}
    </div>
    <CodeWell label={heading}>
      {lines.map((line, i) => (
        <span
          key={i}
          className={cn('block min-h-[18px]', line.tone === undefined ? '' : TONE[line.tone])}
        >
          {line.text}
        </span>
      ))}
    </CodeWell>
  </div>
);
