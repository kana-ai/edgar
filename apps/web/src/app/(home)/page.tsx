import { HomeView } from '#web/components/screens/home';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { homeAddressOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadHome } from '#web/library/services/home';
import { shellOf } from '#web/library/services/shell';

/**
 * Home: what waits on the signed-in person, then what runs, is queued, and finished; `?project=` shows one project and `?run=` opens a run's panel.
 * @param props The address's query.
 * @returns The Home page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
  const shell = await shellOf(client);
  if (!shell.ok) {
    return (
      <Refused
        current="home"
        title="Home"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  const home = await loadHome(
    client,
    homeAddressOf(query),
    new Date(),
    zoneOf(process.env),
    shell.value.admin,
  );
  return <HomeView {...home} viewer={shell.value.viewer} waitingCount={shell.value.waitingCount} />;
}
