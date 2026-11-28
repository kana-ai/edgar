import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '#ui/button/index';
import { CodeWell, Ticket } from '#ui/data-display/index';
import { ArrowDown01Icon, ArrowUp01Icon, Icon } from '#ui/icon/index';
import {
  Crumb,
  HREF,
  PageHeader,
  type Result,
  ScreenFrame,
  type ScreenNav,
} from '#ui/screens/frame/index';
import { type RunSummary, SummaryPanel } from '#ui/screens/summary/index';
import { AnswerForm } from './answer-form';
import { type AnswerKeys, useAnswerKeys } from './answer-keys';
import { AnsweredCard } from './answered-card';
import type { Answer, Question, QuestionPart } from './types';

/** A refused answer says why; the question stays open. */
export type AnswerOutcome = Result<null, string>;

/** The question, the run that asked it, and what each action does. */
export type AnswerScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  question: Question;
  /** The run that asked, beside the question. */
  summary: RunSummary;
  /** Set once answered: the answer as written to the ticket. */
  answered?: string | undefined;
  /** An instruction already typed, e.g. a draft kept across visits. */
  initialText?: string | undefined;
  onAnswer: (answer: Answer) => Promise<AnswerOutcome> | AnswerOutcome;
  onLater: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onOpenRun: () => void;
};

/** What the question explains: its paragraphs, and each log in a well that keeps its lines whole and opens on the last one. */
const Context = ({ parts }: { parts: readonly QuestionPart[] }) =>
  parts.length === 0 ? null : (
    <div className="mt-3 flex flex-col gap-4">
      {parts.map((part, i) =>
        part.kind === 'prose' ? (
          <p key={i} className="m-0 text-body text-text">
            {part.text}
          </p>
        ) : (
          <div key={i}>
            <h3 className="m-0 mb-1.5 text-meta font-medium text-muted">{part.label}</h3>
            <CodeWell label={part.label} end>
              {part.lines}
            </CodeWell>
          </div>
        ),
      )}
    </div>
  );

const recommendedOf = (question: Question) =>
  (question.options.find((option) => option.recommended === true) ?? question.options[0])?.id;

const textOf = (question: Question, answer: Answer) => {
  switch (answer.kind) {
    case 'option': {
      const title = question.options.find((option) => option.id === answer.id)?.title ?? answer.id;
      return answer.text === undefined ? title : `${title}: ${answer.text}`;
    }
    case 'text':
      return answer.text;
    default:
      answer satisfies never;
      throw new Error('unreachable');
  }
};

/**
 * The answer state: what is picked or typed, the send, and whether it was refused or answered.
 * @param props The screen's props.
 * @returns The state and its setters.
 */
const useAnswer = (props: AnswerScreenProps) => {
  const { question } = props;
  const [selected, setSelected] = useState(recommendedOf(question));
  const [text, setText] = useState(props.initialText ?? '');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [done, setDone] = useState(props.answered);
  const answered = props.answered ?? done;

  const send = () => {
    if (busy || answered !== undefined) return;
    const instruction = text.trim();
    const own = instruction !== '';
    if (selected === undefined && !own) return;
    const answer: Answer =
      selected === undefined
        ? { kind: 'text', text: instruction }
        : { kind: 'option', id: selected, ...(own ? { text: instruction } : {}) };
    setRefusal(null);
    const settle = (outcome: AnswerOutcome) => {
      setBusy(false);
      if (outcome.ok) setDone(textOf(question, answer));
      else setRefusal(outcome.error);
    };
    const outcome = props.onAnswer(answer);
    if (!(outcome instanceof Promise)) {
      settle(outcome);
      return;
    }
    setBusy(true);
    outcome.then(settle, (bug: unknown) => {
      setBusy(false);
      reportError(bug);
    });
  };
  return { selected, text, setText, busy, refusal, answered, send, pick: setSelected };
};

/**
 * One question at a time: the recommended answer picked, 1–3 pick, an optional instruction beside it, Enter sends, L later, J and K move on.
 * @param props The question, the run beside it and the actions.
 * @returns The Answer screen.
 */
export const AnswerScreen = (props: AnswerScreenProps) => {
  const { question } = props;
  const state = useAnswer(props);
  const keysOf = (): AnswerKeys => ({
    count: question.options.length,
    answered: state.answered !== undefined,
    pick: (index) => {
      const option = question.options[index];
      if (option !== undefined) state.pick(option.id);
    },
    send: state.send,
    onLater: props.onLater,
    onPrevious: props.onPrevious,
    onNext: props.onNext,
  });
  const keys = useRef(keysOf());
  useLayoutEffect(() => {
    keys.current = keysOf();
  });
  useAnswerKeys(keys);

  const { index, total } = question.position;
  return (
    <ScreenFrame
      current="home"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      detail={<SummaryPanel summary={props.summary} onOpenRun={props.onOpenRun} />}
    >
      <PageHeader
        end={
          <>
            <span className="me-1.5 text-meta text-muted">
              {`${index} of ${total}${state.answered === undefined ? '' : ' · answered'}`}
            </span>
            <Button
              variant="quiet"
              iconOnly={{ label: 'Previous question (K)' }}
              startIcon={<Icon icon={ArrowUp01Icon} className="text-muted" />}
              onClick={props.onPrevious}
            />
            <Button
              variant="quiet"
              iconOnly={{ label: 'Next question (J)' }}
              startIcon={<Icon icon={ArrowDown01Icon} className="text-muted" />}
              onClick={props.onNext}
            />
          </>
        }
      >
        <Crumb parent="Home" parentHref={HREF.home} current="Question" />
      </PageHeader>
      <div className="flex min-h-0 flex-1 justify-center overflow-y-auto px-10 pt-16 pb-10 max-sm:px-4 max-sm:pt-8">
        <section aria-labelledby="question" className="flex w-full max-w-150 flex-col">
          <p className="m-0 text-meta text-muted">
            <Ticket id={question.ticket} href={question.ticketHref} className="inline" />
            {` · ${question.runTitle} · asked ${question.asked}`}
          </p>
          <h2
            id="question"
            className="m-0 mt-2 text-[20px] leading-7 font-medium tracking-[-0.01em] text-balance text-ink"
          >
            {question.text}
          </h2>
          <Context parts={question.context} />
          {state.answered === undefined ? (
            <AnswerForm
              options={question.options}
              selected={state.selected}
              text={state.text}
              busy={state.busy}
              refusal={state.refusal}
              onSelect={state.pick}
              onText={state.setText}
              onSend={state.send}
              onLater={props.onLater}
            />
          ) : (
            <AnsweredCard
              answer={state.answered}
              ticket={question.ticket}
              ticketHref={question.ticketHref}
              position={question.position}
              onNext={props.onNext}
              onOpenRun={props.onOpenRun}
            />
          )}
        </section>
      </div>
    </ScreenFrame>
  );
};
