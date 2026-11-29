import { AgentsView, AgentView } from '#web/components/screens/agents';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { firstOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import { loadAgent, loadAgents } from '#web/library/services/agents';
import { shellOf } from '#web/library/services/shell';

/**
 * Agents: every agent the workspace defines with its week; `?agent=` opens one agent's page.
 * shortcut: the access is viewer or operator from the account, so admin-only edits stay hidden while no route backs them; read the role itself once an edit route exists.
 * @param props The address's query.
 * @returns The Agents page.
 */
export default async function Page(props: {
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, query] = await Promise.all([requestClient(), props.searchParams]);
  const shell = await shellOf(client);
  if (!shell.ok) {
    return (
      <Refused
        current="agents"
        title="Agents"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  const { waitingCount, viewer } = shell.value;
  const access = viewer ? 'viewer' : 'operator';
  const name = firstOf(query['agent']);
  const [now, zone] = [new Date(), zoneOf(process.env)];
  if (name === undefined) {
    const { agents, projects } = await loadAgents(client, now, zone);
    return (
      <AgentsView agents={agents} projects={projects} access={access} waitingCount={waitingCount} />
    );
  }
  const agent = await loadAgent(client, name, now, zone);
  if (agent.kind === 'refused') {
    return (
      <Refused
        current="agents"
        title="Agents"
        waitingCount={waitingCount}
        state={refusalStateOf(agent.refusal)}
        sentence={sentenceOf(agent.refusal)}
      />
    );
  }
  return <AgentView agent={agent.agent} access={access} waitingCount={waitingCount} />;
}
