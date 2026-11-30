import { RunsView } from '#web/components/screens/runs';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { runsAddressOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadRuns } from '#web/library/services/runs';
import { shellOf } from '#web/library/services/shell';

/**
 * Runs: every run, newest first, by tab, ticket, filters and page from the address.
 * @param props The address's query.
 * @returns The Runs page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
  const address = runsAddressOf(query);
  const [shell, runs] = await Promise.all([
    shellOf(client),
    loadRuns(client, address, new Date(), zoneOf(process.env)),
  ]);
  if (!shell.ok) {
    return (
      <Refused
        current="runs"
        title="Runs"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  return (
    <RunsView
      {...runs}
      address={address}
      waitingCount={shell.value.waitingCount}
      costs={shell.value.admin}
      viewer={shell.value.viewer}
    />
  );
}
