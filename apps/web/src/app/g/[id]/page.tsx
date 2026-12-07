import { redirect } from 'next/navigation';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { alertPage } from '#web/library/services/alert';
import { shellOf } from '#web/library/services/shell';

/**
 * An alert issue a link of the previous console names: it opens the run that worked on the issue, or says no run did.
 * @param props The issue id.
 * @returns The page that says why no run opens.
 */
export default async function Page(props: { readonly params: Promise<{ readonly id: string }> }) {
  const [client, params] = await Promise.all([requestClient(), props.params]);
  const [shell, page] = await Promise.all([shellOf(client), alertPage(client, params.id)]);
  if (!shell.ok) {
    return (
      <Refused
        current="runs"
        title="A run for this alert"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  const frame = {
    current: 'runs',
    title: 'A run for this alert',
    back: { label: 'Open Runs', href: '/runs' },
    waitingCount: shell.value.waitingCount,
    accountName: shell.value.accountName,
  };
  if (!page.ok) {
    return (
      <Refused {...frame} state={refusalStateOf(page.error)} sentence={sentenceOf(page.error)} />
    );
  }
  if (page.value !== null) redirect(page.value);
  return (
    <Refused
      {...frame}
      state="missing"
      sentence="No run you can see worked on this alert yet. Its project may be hidden from you, or Edgar left the alert alone."
    />
  );
}
