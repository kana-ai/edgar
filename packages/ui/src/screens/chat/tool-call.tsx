import { useState } from 'react';
import { CodeWell, KindTile } from '#ui/data-display/index';
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  File01Icon,
  Icon,
  TestTube01Icon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import type { ToolCallRow, ToolGroup } from './types';

export type ToolCallProps = {
  summary: string;
  took: string;
  running?: boolean | undefined;
  groups: readonly ToolGroup[];
  defaultOpen?: boolean | undefined;
};

const Spinner = () => (
  <span
    aria-hidden="true"
    className="size-[11px] shrink-0 rounded-full border-[1.5px] border-run border-e-transparent motion-safe:animate-spin"
  />
);

const Row = ({ call, first }: { call: ToolCallRow; first: boolean }) => (
  <li
    className={cn(
      'relative grid grid-cols-[18px_minmax(0,1fr)_auto] gap-x-2.5 ps-5 pe-3',
      call.output === undefined ? 'min-h-[30px] items-center' : 'items-start pt-1.5 pb-2.5',
      !first &&
        'before:absolute before:inset-x-3 before:start-12 before:top-0 before:border-t before:border-dashed before:border-rule',
    )}
  >
    <KindTile tone="tool" className={call.output === undefined ? undefined : 'mt-px'}>
      <Icon icon={call.kind === 'file' ? File01Icon : TestTube01Icon} size={14} />
    </KindTile>
    <div className="min-w-0">
      <span className="block truncate font-mono text-meta leading-5 text-ink">{call.name}</span>
      {call.output === undefined ? null : (
        <CodeWell label={`${call.name} output`} className="mt-1.5">
          {call.output.map((line) => (
            <span key={line.text} className={cn('block', line.muted === true && 'text-muted')}>
              {line.text}
            </span>
          ))}
        </CodeWell>
      )}
    </div>
    <span className="text-meta text-muted">{call.meta}</span>
  </li>
);

/** A folded line for what the agent read and ran; it opens to each call. */
export const ToolCall = ({
  summary,
  took,
  running = false,
  groups,
  defaultOpen = false,
}: ToolCallProps) => {
  const [open, setOpen] = useState(defaultOpen);
  const line = (
    <>
      {summary}
      {took === '' ? null : <span className="text-meta text-muted">{`· ${took}`}</span>}
    </>
  );
  if (running || groups.length === 0) {
    return (
      <p className="m-0 flex h-6 items-center gap-1.5 self-start ps-1 text-body text-muted">
        {running ? <Spinner /> : null}
        {line}
      </p>
    );
  }
  if (!open) {
    return (
      <button
        type="button"
        aria-expanded={false}
        onClick={() => {
          setOpen(true);
        }}
        className="inline-flex h-6 cursor-pointer items-center gap-1.5 self-start rounded-[6px] border-0 bg-transparent ps-1 pe-1.5 text-body text-muted outline-none hover-fine:hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Icon icon={ArrowRight01Icon} size={14} className="size-3 text-muted" />
        {line}
      </button>
    );
  }
  return groups.map((group) => (
    <section
      key={group.title}
      aria-label={group.title}
      className="flex flex-col rounded-[10px] py-1 shadow-card inset-ring-[0.5px] inset-ring-line"
    >
      <button
        type="button"
        aria-expanded
        onClick={() => {
          setOpen(false);
        }}
        className="flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[8px] border-0 bg-transparent ps-2 pe-3 text-start text-body font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
      >
        <Icon icon={ArrowDown01Icon} size={14} className="size-3 text-muted" />
        {group.title}
        <span className="ms-auto text-meta font-normal text-muted">{group.took}</span>
      </button>
      <ul className="m-0 list-none p-0">
        {group.calls.map((call, i) => (
          <Row key={`${i}:${call.name}`} call={call} first={i === 0} />
        ))}
      </ul>
    </section>
  ));
};
