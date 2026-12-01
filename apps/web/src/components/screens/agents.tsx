'use client';

import { toast } from '@edgar/ui/feedback';
import {
  AgentScreen,
  AgentsScreen,
  type Access,
  type AgentsData,
  type AgentsTab,
  type Remote,
  type StandingAgent,
} from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { proposeMemory } from '#web/library/actions/agents/propose';
import { searchMemory } from '#web/library/actions/agents/search';
import { searchedOf, type Searched } from '#web/library/services/agents';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { say } from '#web/components/shell/toasts';

/** The agents table, the projects a memory can be proposed in, what the person may do, and the frame's facts. */
export type AgentsViewProps = {
  readonly agents: Remote<AgentsData, 'unavailable'>;
  readonly projects: readonly string[];
  readonly access: Access;
  readonly waitingCount: number;
};

/** One agent's page, what the person may do, and the frame's facts. */
export type AgentViewProps = {
  readonly agent: StandingAgent;
  readonly access: Access;
  readonly waitingCount: number;
};

/**
 * Holds the memory search: a new search replaces the results.
 * @returns The last search, the search handler, and the handler that forgets it.
 */
function useMemorySearch() {
  const [searched, setSearched] = useState<Searched | undefined>(undefined);
  const [, startTransition] = useTransition();
  const search = (query: string) => {
    setSearched({ state: 'loading' });
    startTransition(async () => {
      setSearched(searchedOf(await searchMemory(query)));
    });
  };
  return {
    memory: searched,
    search,
    clear: () => {
      setSearched(undefined);
    },
  };
}

/**
 * Agents wired to the router and memory: the search filters the table here, a row opens its agent in the address, and memory is searched and proposed through server actions.
 * @param props The agents table and the projects.
 * @returns The Agents screen.
 */
export function AgentsView(props: AgentsViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const [tab, setTab] = useState<AgentsTab>('agents');
  const [query, setQuery] = useState('');
  const memory = useMemorySearch();
  return (
    <AgentsScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      access={props.access}
      tab={tab}
      onTabChange={(next) => {
        setTab(next);
        setQuery('');
      }}
      query={query}
      onQueryChange={setQuery}
      agents={props.agents}
      memory={memory.memory}
      onSearchMemory={memory.search}
      onClearMemory={memory.clear}
      projects={props.projects}
      onProposeMemory={async (draft) => {
        const outcome = await proposeMemory(draft);
        if (outcome.ok) say('Proposed. An operator must accept it before agents read it.', false);
        return outcome;
      }}
      onOpenAgent={(name) => {
        router.push(`/agents?agent=${encodeURIComponent(name)}`);
      }}
      onOpenRuns={() => {
        router.push('/runs');
      }}
      onRetry={() => {
        router.refresh();
      }}
    />
  );
}

/**
 * One agent wired to the router: what it is told, its skills and its recent sessions, read only.
 * shortcut: instructions change in AGENT.md on the server, since no route writes them; More says so, and Edit instructions, Keep as standing agent and the failing agent's retry stay hidden because the view passes no handler for them. Add each when its route exists.
 * @param props The agent's page.
 * @returns The agent screen.
 */
export function AgentView(props: AgentViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  return (
    <AgentScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      access={props.access}
      agent={props.agent}
      onRetire={() => ({
        ok: false,
        message: 'Agents from the agents folder are not retired here.',
      })}
      onMore={() => {
        toast({
          kind: 'plain',
          title: `Change ${props.agent.file} on the server; edgard uses it after a restart.`,
        });
      }}
      onOpenRuns={() => {
        router.push('/runs');
      }}
      onOpenIntegrations={() => {
        router.push('/integrations');
      }}
    />
  );
}
