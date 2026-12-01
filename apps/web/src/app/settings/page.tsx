import { headers } from 'next/headers';
import { SettingsView } from '#web/components/screens/settings';
import { Refused } from '#web/components/shell/states';
import { requestChosen, requestClient } from '#web/library/api/client';
import { firstOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { adminOf, deniedOf, loadSettings, pageOf } from '#web/library/services/settings';
import { profileOf, shellOf } from '#web/library/services/shell';

/**
 * Settings: Profile, Preferences and Model keys for everyone, and edgar.toml as General, Members and Files for an admin, with the doctor's last word.
 * @param props The address's query.
 * @returns The Settings page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query, incoming, chosen] = await Promise.all([
    requestClient(),
    props.searchParams,
    headers(),
    requestChosen(),
  ]);
  const shell = await shellOf(client);
  if (!shell.ok) {
    return (
      <Refused
        current="settings"
        title="Settings"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  const { waitingCount } = shell.value;
  const profile = profileOf(shell.value, incoming);
  const settings = await loadSettings(
    client,
    profile,
    new Date(),
    chosen.zone,
    chosen.workspaceZone,
  );
  if (settings.kind === 'refused') {
    return (
      <Refused
        current="settings"
        title="Settings"
        waitingCount={waitingCount}
        state={refusalStateOf(settings.refusal)}
        sentence={sentenceOf(settings.refusal)}
      />
    );
  }
  const asked = firstOf(query['page']);
  const denied = deniedOf(asked, settings.pages);
  return (
    <SettingsView
      settings={settings.settings}
      saved={settings.saved}
      page={denied ?? pageOf(asked, settings.pages)}
      denied={denied === undefined ? undefined : { page: denied, admin: await adminOf(client) }}
      pages={settings.pages}
      chosen={chosen}
      waitingCount={waitingCount}
    />
  );
}
