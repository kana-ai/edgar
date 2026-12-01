import { IntegrationsView } from '#web/components/screens/integrations';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadIntegrations } from '#web/library/services/integrations';
import { shellOf } from '#web/library/services/shell';

/**
 * Integrations: every mounted extension with the doctor's checks, run anew on each visit; only an Admin may read them, so anyone else sees the closed door.
 * @returns The Integrations page.
 */
export default async function Page() {
  const client = await requestClient();
  const shell = await shellOf(client);
  if (!shell.ok) {
    return (
      <Refused
        current="integrations"
        title="Integrations"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  const { waitingCount, admin } = shell.value;
  if (!admin) {
    return (
      <Refused
        current="integrations"
        title="Integrations"
        waitingCount={waitingCount}
        state="denied"
        sentence="Only an Admin sees the integrations."
      />
    );
  }
  const integrations = await loadIntegrations(client);
  if (integrations.kind === 'refused') {
    return (
      <Refused
        current="integrations"
        title="Integrations"
        waitingCount={waitingCount}
        state={refusalStateOf(integrations.refusal)}
        sentence={sentenceOf(integrations.refusal)}
      />
    );
  }
  return (
    <IntegrationsView
      integrations={integrations.integrations}
      choices={integrations.choices}
      canManage
      waitingCount={waitingCount}
    />
  );
}
