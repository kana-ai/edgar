import { IntegrationsView } from '#web/components/screens/integrations';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadIntegrations } from '#web/library/services/integrations';
import { shellOf } from '#web/library/services/shell';

/**
 * Integrations: every mounted extension with the doctor's checks, run anew on each visit.
 * @returns The Integrations page.
 */
export default async function Page() {
  const client = await requestClient();
  const [shell, integrations] = await Promise.all([shellOf(client), loadIntegrations(client)]);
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
  const { waitingCount, viewer } = shell.value;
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
      page={{ nextCursor: integrations.nextCursor, count: integrations.count }}
      choices={integrations.choices}
      canManage={!viewer}
      waitingCount={waitingCount}
    />
  );
}
