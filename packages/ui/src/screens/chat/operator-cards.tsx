import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '#ui/button/index';
import { StatusChip, Ticket } from '#ui/data-display/index';
import { Icon, Tick02Icon } from '#ui/icon/index';
import { type Question, AnswerOptions } from '#ui/screens/decide/index';
import { KeyCap } from '#ui/screens/frame/index';

const inField = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

/** Calls the latest handler for page keys typed outside a text field. */
const usePageKeys = (onKey: (event: KeyboardEvent) => boolean, active: boolean) => {
  const latest = useRef(onKey);
  useLayoutEffect(() => {
    latest.current = onKey;
  });
  useEffect(() => {
    if (!active) return undefined;
    const listen = (event: KeyboardEvent) => {
      if (inField(event.target) || event.defaultPrevented) return;
      if (latest.current(event)) event.preventDefault();
    };
    document.addEventListener('keydown', listen);
    return () => {
      document.removeEventListener('keydown', listen);
    };
  }, [active]);
};

export type QuestionCardProps = {
  question: Question;
  answered?: string | undefined;
  /** Viewers read the question; only operators answer. */
  canAct: boolean;
  /** Sends the answer; without it the question reads only, as for a viewer. */
  onAnswer?: ((id: string) => void) | undefined;
};

/** The run's question in its thread: the same answers as Home, 1–3 pick, Enter sends. */
export const QuestionCard = ({ question, answered, canAct, onAnswer }: QuestionCardProps) => {
  const answer = canAct ? onAnswer : undefined;
  const [selected, setSelected] = useState(
    () => question.options.find((option) => option.recommended === true)?.id,
  );
  const pick = question.options.find((option) => option.id === selected);
  usePageKeys(
    (event) => {
      const n = Number.parseInt(event.key, 10);
      const option = question.options[n - 1];
      if (option !== undefined && !event.metaKey && !event.ctrlKey) {
        setSelected(option.id);
        return true;
      }
      if (
        event.key === 'Enter' &&
        !(event.target instanceof HTMLButtonElement) &&
        pick !== undefined &&
        answer !== undefined
      ) {
        answer(pick.id);
        return true;
      }
      return false;
    },
    answer !== undefined && answered === undefined,
  );

  return (
    <div className="flex flex-col gap-3">
      <h2 className="m-0 text-[15px] leading-[22px] font-medium text-ink">{question.text}</h2>
      {answered === undefined ? (
        <>
          <div className="[&>[role=radiogroup]]:mt-0">
            <AnswerOptions options={question.options} selected={selected} onSelect={setSelected} />
          </div>
          {answer === undefined ? null : (
            <div className="flex items-center gap-3">
              <p className="m-0 flex-1 text-meta text-muted">
                The same question as on Home. Answering here answers it there and writes it to{' '}
                <Ticket id={question.ticket} href={question.ticketHref} className="inline" />.
              </p>
              {pick === undefined ? null : (
                <Button
                  size="lg"
                  variant="primary"
                  onClick={() => {
                    answer(pick.id);
                  }}
                >
                  {`Send ${pick.title}`} <KeyCap onPrimary>↵</KeyCap>
                </Button>
              )}
            </div>
          )}
        </>
      ) : (
        <output className="flex flex-col gap-3 rounded-[12px] p-4 shadow-card inset-ring-[0.5px] inset-ring-line">
          <span className="flex items-center gap-2.5 text-body text-muted">
            <span className="inline-flex size-5 items-center justify-center rounded-full bg-ok-soft text-ok">
              <Icon icon={Tick02Icon} size={14} className="size-3" />
            </span>
            <span>
              <b className="font-medium text-ink">{answered}</b> · answered by you, just now
            </span>
          </span>
          <span className="text-body text-muted">
            Written to <Ticket id={question.ticket} href={question.ticketHref} className="inline" />{' '}
            and cleared from Home. The run is working again.
          </span>
        </output>
      )}
    </div>
  );
};

export type OutsideCardProps = {
  asked: string;
  text: string;
  decided?: 'in' | 'out' | undefined;
  canAct: boolean;
  /** Lets the work in or keeps it out; without it the card reads only, as for a viewer. */
  onDecide?: ((decision: 'in' | 'out') => void) | undefined;
};

/** Work asked from outside the team waits here until an operator lets it in. */
export const OutsideCard = ({ asked, text, decided, canAct, onDecide }: OutsideCardProps) => {
  const decide = canAct ? onDecide : undefined;
  usePageKeys(
    (event) => {
      if (decide === undefined) return false;
      if (event.key === 'Escape') decide('out');
      else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) decide('in');
      else return false;
      return true;
    },
    decide !== undefined && decided === undefined,
  );

  return (
    <div className="flex flex-col gap-2 rounded-[10px] bg-panel py-2.5 ps-3 pe-2.5 shadow-card inset-ring-[0.5px] inset-ring-line">
      <div className="flex items-center gap-2 text-meta text-muted">
        {decided === undefined ? (
          <StatusChip state="waiting" label="Needs an operator" />
        ) : (
          <StatusChip
            state={decided === 'in' ? 'succeeded' : 'cancelled'}
            label={decided === 'in' ? 'Let in' : 'Kept out'}
          />
        )}
        <span>{decided === undefined ? `asked ${asked}` : 'by you, just now'}</span>
      </div>
      <p className="m-0 text-body text-ink">{text}</p>
      {decide !== undefined && decided === undefined ? (
        <div className="flex justify-end gap-2">
          <Button
            size="lg"
            onClick={() => {
              decide('out');
            }}
          >
            Keep it out <KeyCap>Esc</KeyCap>
          </Button>
          <Button
            size="lg"
            variant="primary"
            onClick={() => {
              decide('in');
            }}
          >
            Let it in <KeyCap onPrimary>⌘↵</KeyCap>
          </Button>
        </div>
      ) : null}
    </div>
  );
};
