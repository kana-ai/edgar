import { ReleasesView } from '#web/components/screens/releases';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { releasesAddressOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadReleases } from '#web/library/services/releases';
import { shellOf } from '#web/library/services/shell';

/**
 * Releases: a project's release notes, newest release first, each with the cards it shipped.
 * @param props The address's query, which holds the project.
 * @returns The Releases page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
  const [shell, releases] = await Promise.all([
    shellOf(client),
    loadReleases(client, releasesAddressOf(query), new Date(), zoneOf(process.env)),
  ]);
  if (!shell.ok) {
    return (
      <Refused
        current="releases"
        title="Releases"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  return <ReleasesView {...releases} waitingCount={shell.value.waitingCount} />;
}
