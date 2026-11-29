import { SettingsView } from '#web/components/screens/settings';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { firstOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadSettings, pageOf } from '#web/library/services/settings';
import { shellOf } from '#web/library/services/shell';

/**
 * Settings: edgar.toml as General, Members and Files for an admin, with the doctor's last word, and Model keys for everyone; anyone else sees only their keys.
 * @param props The address's query.
 * @returns The Settings page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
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
  const { waitingCount, email } = shell.value;
  const zone = zoneOf(process.env);
  const settings = await loadSettings(client, email, new Date(), zone);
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
  return (
    <SettingsView
      settings={settings.settings}
      saved={settings.saved}
      page={pageOf(firstOf(query['page']), settings.pages)}
      pages={settings.pages}
      zone={zone}
      waitingCount={waitingCount}
      email={email}
      members={settings.members}
      checks={settings.checks}
    />
  );
}
