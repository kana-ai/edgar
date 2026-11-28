import type { ReactNode } from 'react';
import { Button } from '#ui/button/index';
import { StatusChip } from '#ui/data-display/index';
import { ArrowUpRight01Icon, Icon } from '#ui/icon/index';
import { PageHeader } from '#ui/screens/frame/index';
import { RichText } from './rich-text';
import type { RichText as Text, ThreadRow } from './types';

export type ThreadHeaderProps = {
  /** Left out for the workspace thread. */
  row?: ThreadRow | undefined;
  /** The workspace thread's spend, e.g. "This thread today **$0.38**". */
  spend?: Text | undefined;
  /** Where the run is, e.g. its stage and spend, after the status chip. */
  line?: Text | undefined;
  /** A run whose messages are gone has nothing to open. */
  canOpenRun?: boolean | undefined;
  /** The button that shows the folded thread list in a narrow window. */
  lead?: ReactNode | undefined;
  onOpenRun: (run: string) => void;
};

/** One 48px row on top of a thread: Workspace with its spend, or the run's ticket, title, status, where it is and Open run. */
export const ThreadHeader = ({
  row,
  spend,
  line,
  canOpenRun = true,
  lead,
  onOpenRun,
}: ThreadHeaderProps) => {
  if (row === undefined) {
    return (
      <PageHeader
        end={
          spend === undefined ? undefined : (
            <span className="text-meta text-muted">
              <RichText text={spend} />
            </span>
          )
        }
      >
        {lead}
        <h1 className="m-0 text-body font-medium text-ink">Workspace</h1>
      </PageHeader>
    );
  }
  return (
    <PageHeader
      end={
        canOpenRun ? (
          <Button
            startIcon={<Icon icon={ArrowUpRight01Icon} size={14} />}
            onClick={() => {
              onOpenRun(row.run);
            }}
          >
            Open run
          </Button>
        ) : undefined
      }
    >
      {lead}
      <h1 className="m-0 flex min-w-0 items-baseline gap-1.5 text-body font-medium text-ink lg:shrink-0">
        <span className="shrink-0 font-mono text-meta font-normal whitespace-nowrap text-muted">
          {row.ticket}
        </span>
        <span className="max-w-[360px] truncate">{row.title}</span>
      </h1>
      <StatusChip state={row.state} label={row.label} />
      {line === undefined ? null : (
        <span className="ms-1 hidden min-w-0 shrink-[100] truncate text-meta text-muted md:inline">
          <RichText text={line} />
        </span>
      )}
    </PageHeader>
  );
};
