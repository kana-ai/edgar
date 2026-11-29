import { redirect } from 'next/navigation';
import { AnswerView } from '#web/components/screens/answer';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadAnswer } from '#web/library/services/answer';
import { shellOf } from '#web/library/services/shell';

/**
 * The question a run asks, one at a time; a run that asks nothing goes to its run page.
 * @param props The run id.
 * @returns The Answer page.
 */
export default async function Page(props: {
  readonly params: Promise<{ readonly runId: string }>;
}) {
  const [client, params] = await Promise.all([requestClient(), props.params]);
  const [shell, answer] = await Promise.all([
    shellOf(client),
    loadAnswer(client, params.runId, new Date(), zoneOf(process.env)),
  ]);
  if (!shell.ok) {
    return (
      <Refused
        current="home"
        title="Answer"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  if (!answer.ok) {
    return (
      <Refused
        current="home"
        title="Answer"
        waitingCount={shell.value.waitingCount}
        accountName={shell.value.accountName}
        state={refusalStateOf(answer.error)}
        sentence={sentenceOf(answer.error)}
      />
    );
  }
  if (answer.value === undefined) redirect(`/runs/${encodeURIComponent(params.runId)}`);
  return <AnswerView {...answer.value} waitingCount={shell.value.waitingCount} />;
}
