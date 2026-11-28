import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { ArrowRight01Icon, Icon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import { Skeleton } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';

/** What a thread with nothing asked yet says. */
type Start = {
  readonly title: string;
  readonly lead: string;
  readonly note: string;
};

/** The workspace thread's first visit. */
const WORKSPACE_START: Start = {
  title: 'Ask about your workspace',
  lead: 'Answers come from your runs, the usage ledger, the code and your tickets.',
  note: 'Chat reads and explains. It does not change code here: work happens in runs, and a run thread steers its run.',
};

/** A run thread with nothing asked yet. */
export const RUN_START: Start = {
  title: 'Ask about this run',
  lead: 'Answers come from the run’s steps, logs, changes and spend.',
  note: 'A question here gets an answer. It does not restart or change the run.',
};

/** Nothing asked yet: what Chat answers from, three questions to start, and what it does not do. */
export const FirstVisit = ({
  start = WORKSPACE_START,
  examples,
  onAsk,
}: {
  start?: Start | undefined;
  examples: readonly string[];
  onAsk: (text: string) => void;
}) => (
  <StatePage
    figure={<Figure name="loupe" label="A magnifying glass over a page" />}
    title={start.title}
    action={
      <div className="flex flex-col items-center">
        <ul className="m-0 flex w-100 list-none flex-col rounded-[12px] p-1 shadow-card inset-ring-[0.5px] inset-ring-line">
          {examples.map((example, i) => (
            <li
              key={example}
              className={cn(
                'relative',
                i > 0 &&
                  'before:absolute before:inset-x-3 before:top-0 before:border-t before:border-dashed before:border-rule',
              )}
            >
              <button
                type="button"
                onClick={() => {
                  onAsk(example);
                }}
                className="flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-[9px] border-0 bg-transparent ps-3 pe-2.5 text-start text-body text-ink outline-none hover-fine:hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span className="flex-1">{example}</span>
                <Icon icon={ArrowRight01Icon} size={14} className="text-muted" />
              </button>
            </li>
          ))}
        </ul>
        <p className="m-0 mt-5 max-w-105 text-meta leading-[18px] text-muted">{start.note}</p>
      </div>
    }
  >
    {start.lead}
  </StatePage>
);

export type ExpiredProps = {
  text: string;
  ticket: string;
  onOpenTicket: (ticket: string) => void;
  onAskInWorkspace: () => void;
};

/** A run thread whose messages were removed after the retention period. */
export const Expired = ({ text, ticket, onOpenTicket, onAskInWorkspace }: ExpiredProps) => (
  <StatePage
    figure={<Figure name="query" label="A query that found nothing" />}
    title="This thread is past retention"
    action={
      <>
        <Button
          onClick={() => {
            onOpenTicket(ticket);
          }}
        >
          {`Open ${ticket}`}
        </Button>
        <Button onClick={onAskInWorkspace}>Ask in Workspace</Button>
      </>
    }
  >
    {text}
  </StatePage>
);

export const ThreadFailed = ({ onRetry }: { onRetry: () => void }) => (
  <StatePage
    figure={<Figure name="plug" label="A plug pulled from its socket" />}
    title="This thread didn’t load"
    action={<Button onClick={onRetry}>Try again</Button>}
  >
    The server didn’t answer. The run keeps going, and messages you sent are kept.
  </StatePage>
);

const Lines = ({ head, widths }: { head: number; widths: readonly string[] }) => (
  <div className="flex flex-col gap-2">
    <Skeleton width={head} />
    <div className="flex flex-col gap-2.5 ps-[26px]">
      {widths.map((width) => (
        <Skeleton key={width} width={0} style={{ width }} />
      ))}
    </div>
  </div>
);

/** The thread's header, run line and messages, in their real shapes. */
export const ThreadSkeleton = () => (
  <>
    <div aria-hidden="true" className="flex h-12 shrink-0 items-center ps-5">
      <Skeleton width={220} />
    </div>
    <div
      aria-hidden="true"
      className="flex h-9 shrink-0 items-center border-y border-dashed border-rule px-5"
    >
      <Skeleton width={320} />
    </div>
    <output
      aria-busy="true"
      aria-label="Loading messages"
      className="flex min-h-0 flex-1 flex-col items-center justify-end overflow-hidden px-6 pb-4"
    >
      <div className="flex w-full max-w-[680px] flex-col gap-[22px]">
        <Skeleton width={300} className="h-[38px] self-end rounded-[16px]" />
        <Lines head={120} widths={['90%', '76%', '84%']} />
        <Skeleton width={220} className="h-[38px] self-end rounded-[16px]" />
        <Lines head={140} widths={['80%', '88%', '60%', '70%']} />
      </div>
    </output>
  </>
);
