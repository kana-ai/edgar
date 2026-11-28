'use client';

import { AnswerScreen, AnswerSkeleton } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { answerQuestion } from '#web/library/actions/runs/answer';
import type { AnswerLoad } from '#web/library/services/answer';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';

/** The answer page's data and the count on Home. */
export type AnswerViewProps = AnswerLoad & { readonly waitingCount: number };

/**
 * The answer page wired to the router and the answer action; a refusal shows the server's sentence on the card.
 * @param props The question, the run beside it, and the questions around it.
 * @returns The Answer screen.
 */
export function AnswerView(props: AnswerViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const go = (runId: string | undefined) => {
    if (runId !== undefined) router.push(`/runs/${encodeURIComponent(runId)}/answer`);
  };
  return (
    <AnswerScreen
      nav={nav}
      accountName={accountName}
      waitingCount={props.waitingCount}
      question={props.question}
      summary={props.summary}
      onAnswer={async (answer) => answerQuestion(props.questionId, answer)}
      onLater={() => {
        router.push('/');
      }}
      onPrevious={() => {
        go(props.previous);
      }}
      onNext={() => {
        go(props.next);
      }}
      onOpenRun={() => {
        router.push(`/runs/${encodeURIComponent(props.question.key)}`);
      }}
    />
  );
}

/**
 * The answer page while its question loads.
 * @returns The Answer skeleton in the app's frame.
 */
export function AnswerLoading() {
  const nav = useScreenNav();
  const { accountName } = useShell();
  return <AnswerSkeleton nav={nav} accountName={accountName} waitingCount={0} />;
}
