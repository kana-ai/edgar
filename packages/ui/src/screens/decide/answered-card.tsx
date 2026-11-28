import { Button } from '#ui/button/index';
import { Ticket } from '#ui/data-display/index';
import { Icon, Tick02Icon } from '#ui/icon/index';
import { KeyCap } from '#ui/screens/frame/index';

export type AnsweredCardProps = {
  answer: string;
  ticket: string;
  /** Where the ticket opens in its tracker, in a new tab. */
  ticketHref?: string | undefined;
  /** Where the answered question sat among those waiting; J goes on only when one follows. */
  position: { readonly index: number; readonly total: number };
  onNext: () => void;
  onOpenRun: () => void;
};

/**
 * What happens after an answer: written to the ticket, the run works again, J goes on.
 * @param props The answer, its ticket, its place among the questions and the actions.
 * @returns The card and how many questions still wait.
 */
export const AnsweredCard = ({
  answer,
  ticket,
  ticketHref,
  position,
  onNext,
  onOpenRun,
}: AnsweredCardProps) => {
  const left = position.total - 1;
  return (
    <>
      <output className="mt-7 flex flex-col gap-3 rounded-[12px] p-4 shadow-card inset-ring-[0.5px] inset-ring-line">
        <p className="m-0 flex items-center gap-2.5 text-body text-muted">
          <span className="inline-flex size-5 items-center justify-center rounded-full bg-ok-soft text-ok">
            <Icon icon={Tick02Icon} size={14} className="size-3" />
          </span>
          <span>
            <b className="font-medium text-ink">{answer}</b> · answered by you, just now
          </span>
        </p>
        <p className="m-0 text-body text-muted">
          Written to <Ticket id={ticket} href={ticketHref} className="inline text-body" />. The run
          is working again.
        </p>
        <div className="flex gap-2">
          {position.index < position.total ? (
            <Button variant="primary" onClick={onNext}>
              Next question <KeyCap onPrimary>J</KeyCap>
            </Button>
          ) : null}
          <Button onClick={onOpenRun}>Open run</Button>
        </div>
      </output>
      <p className="m-0 mt-4 text-meta text-muted">
        {left === 0 ? 'Nothing else waits on you' : `${left} left waiting on you`}
      </p>
    </>
  );
};
