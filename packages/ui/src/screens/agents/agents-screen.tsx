import { type ReactNode, useState } from 'react';
import { Button } from '#ui/button/index';
import { Add01Icon, Icon } from '#ui/icon/index';
import { Tab, TabList, Tabs } from '#ui/navigation/index';
import { PageHeader, type Remote, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import { AgentsFilterBar } from './agents-filters';
import { agentsSummary, filterAgents, matchAgents } from './agents-logic';
import { AgentsSearch } from './agents-search';
import { AgentsFailed, AgentsNoMatch, AgentsNone, AgentsSkeleton } from './agents-states';
import { AgentsTable } from './agents-table';
import { MemoryList } from './memory/memory-list';
import { MemoryPanel } from './memory/memory-panel';
import { MemoryIntro, MemoryNoMatch, MemoryRefused } from './memory/memory-states';
import { ProposeDialog } from './memory/propose-dialog';
import type {
  Access,
  AgentFilters,
  AgentsData,
  AgentsTab,
  MemoryDraft,
  MemoryResults,
} from './types';

const isTab = (value: string): value is AgentsTab => value === 'agents' || value === 'memory';

export type AgentsScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  accountName: string;
  access: Access;
  tab: AgentsTab;
  onTabChange: (tab: AgentsTab) => void;
  /** Agents are filtered here as you type; memory is searched by the server on Enter. */
  query: string;
  onQueryChange: (query: string) => void;
  agents: Remote<AgentsData, 'unavailable'>;
  /** The last memory search: undefined before one, loading while it runs, the server's sentence when refused. */
  memory: Remote<MemoryResults, string> | undefined;
  onSearchMemory: (query: string) => void;
  /** Forgets the last memory search, so the tab starts over. */
  onClearMemory: () => void;
  /** The projects a memory can be proposed in; with none, or for a viewer, Propose stays hidden. */
  projects: readonly string[];
  onProposeMemory: (draft: MemoryDraft) => ConfirmationOutcome | Promise<ConfirmationOutcome>;
  onOpenAgent: (id: string) => void;
  onOpenRuns: () => void;
  onRetry: () => void;
};

const AgentsBody = (props: AgentsScreenProps): ReactNode => {
  const { agents } = props;
  const [filters, setFilters] = useState<AgentFilters>({});
  if (agents.state === 'loading') return <AgentsSkeleton />;
  if (!agents.result.ok) return <AgentsFailed onRetry={props.onRetry} />;
  const all = agents.result.value.agents;
  if (all.length === 0) return <AgentsNone onOpenRuns={props.onOpenRuns} />;
  const shown = filterAgents(matchAgents(all, props.query), filters);
  return (
    <>
      <AgentsFilterBar
        agents={all}
        filters={filters}
        onFiltersChange={setFilters}
        summary={agentsSummary(all)}
      />
      {shown.length === 0 ? (
        <AgentsNoMatch
          query={props.query.trim()}
          filtered={Object.values(filters).some((value) => value !== undefined)}
          onClear={() => {
            props.onQueryChange('');
            setFilters({});
          }}
        />
      ) : (
        <AgentsTable
          key={`${props.query}|${filters.runtime}|${filters.model}|${filters.activity}`}
          agents={shown}
          busiest={Math.max(0, ...all.map((agent) => agent.week.sessions))}
          onOpen={props.onOpenAgent}
        />
      )}
    </>
  );
};

const search = (props: AgentsScreenProps) => {
  const words = props.query.trim();
  if (words !== '') props.onSearchMemory(words);
};

const MemoryBody = ({
  selectedId,
  onSelect,
  ...props
}: AgentsScreenProps & { selectedId: string | undefined; onSelect: (id: string) => void }) => {
  const { memory } = props;
  if (memory === undefined) return <MemoryIntro />;
  if (memory.state === 'loading') return <AgentsSkeleton label="Searching memory" />;
  if (!memory.result.ok) {
    return (
      <MemoryRefused
        message={memory.result.error}
        onRetry={() => {
          search(props);
        }}
      />
    );
  }
  const results = memory.result.value;
  if (results.entries.length === 0) {
    return (
      <MemoryNoMatch
        query={results.query}
        onClear={() => {
          props.onQueryChange('');
          props.onClearMemory();
        }}
      />
    );
  }
  return <MemoryList results={results} selectedId={selectedId} onSelect={onSelect} />;
};

const HeaderEnd = (props: AgentsScreenProps & { onPropose: () => void }) => (
  <>
    <AgentsSearch
      tab={props.tab}
      query={props.query}
      onQueryChange={props.onQueryChange}
      onSubmit={() => {
        search(props);
      }}
    />
    {props.tab === 'memory' && props.access !== 'viewer' && props.projects.length > 0 ? (
      <Button startIcon={<Icon icon={Add01Icon} size={14} />} onClick={props.onPropose}>
        <span className="max-md:sr-only">Propose a memory</span>
      </Button>
    ) : null}
  </>
);

/** Agents and project memory: the standing agents, then what operators accepted for them to read. */
export const AgentsScreen = (props: AgentsScreenProps) => {
  const { agents, memory, tab } = props;
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [proposing, setProposing] = useState(false);
  const data = agents.state === 'loaded' && agents.result.ok ? agents.result.value : undefined;
  const entries = memory?.state === 'loaded' && memory.result.ok ? memory.result.value.entries : [];
  const selected = tab === 'memory' ? entries.find((entry) => entry.id === selectedId) : undefined;
  const count = data?.agents.filter((agent) => agent.group !== 'retired').length;
  const tabs = (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        if (isTab(next)) props.onTabChange(next);
      }}
    >
      <TabList label="Agents and memory">
        <Tab value="agents" count={count}>
          All agents
        </Tab>
        <Tab value="memory">Project memory</Tab>
      </TabList>
    </Tabs>
  );
  return (
    <ScreenFrame
      current="agents"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      detail={
        selected === undefined ? undefined : (
          <MemoryPanel
            entry={selected}
            onClose={() => {
              setSelectedId(undefined);
            }}
          />
        )
      }
    >
      <PageHeader
        end={
          <HeaderEnd
            {...props}
            onPropose={() => {
              setProposing(true);
            }}
          />
        }
      >
        <h1 className="m-0 me-2 text-body font-medium text-ink">Agents</h1>
        <div className="max-md:hidden">{tabs}</div>
      </PageHeader>
      <div className="shrink-0 px-3 pb-1 md:hidden">{tabs}</div>
      {tab === 'agents' ? (
        <AgentsBody {...props} />
      ) : (
        <MemoryBody {...props} selectedId={selectedId} onSelect={setSelectedId} />
      )}
      {props.projects.length > 0 ? (
        <ProposeDialog
          open={proposing}
          onOpenChange={setProposing}
          projects={props.projects}
          onPropose={props.onProposeMemory}
        />
      ) : null}
    </ScreenFrame>
  );
};
