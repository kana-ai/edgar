import { UsageView } from '#web/components/screens/usage';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { usagePagingOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadUsage } from '#web/library/services/usage';
import { shellOf } from '#web/library/services/shell';

/**
 * Usage: this month's estimated spend by run, step, model and day, with today and the month beside the per-run limit; only an Admin may read it, so anyone else sees the closed door.
 * @param props The address's query, which holds the page of runs.
 * @returns The Usage page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
  const shell = await shellOf(client);
  if (!shell.ok) {
    return (
      <Refused
        current="usage"
        title="Usage"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  if (!shell.value.admin) {
    return (
      <Refused
        current="usage"
        title="Usage"
        state="denied"
        sentence="Only an Admin sees what runs cost."
      />
    );
  }
  const usage = await loadUsage(client, new Date(), zoneOf(process.env), usagePagingOf(query));
  return <UsageView {...usage} waitingCount={shell.value.waitingCount} />;
}
