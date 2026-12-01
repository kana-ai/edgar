import type { Client, Outcome as Answer, OutputOf, Refusal } from '@edgar/contracts';
import { formatCents } from '@edgar/ui/data-display';
import type {
  AgentIcon,
  AgentsData,
  MemoryDraft,
  MemoryResults,
  Remote,
  Round,
  StandingAgent,
} from '@edgar/ui/screens';
import type { ConfirmationOutcome } from '@edgar/ui/surfaces';
import { everyPage } from '#web/library/api/pages';
import { startedOf } from '#web/library/rules/format';
import { runNameOf } from '#web/library/rules/runs';
import { confirmationOf, remoteOf, sentenceOf } from '#web/library/rules/outcome';

type Summary = OutputOf<'agentsList'>['agents'][number];
type Session = OutputOf<'agentsGet'>['sessions'][number];
type Outcome = Session['outcome'];

/** Every agent, and the projects the person sees, where a memory can be proposed. */
export type AgentsLoad = {
  readonly agents: Remote<AgentsData, 'unavailable'>;
  readonly projects: readonly string[];
};

/** The memory tab's last search, or the server's sentence when it was refused. */
export type Searched = Remote<MemoryResults, string>;

/** The most memories one search page reads. */
const memoryLimit = 200;

/** The most agent pages read for one screen: 2,000 agents. */
const agentPages = 10;

/** One agent's page, or the refusal that replaces it. */
export type AgentLoad =
  | { readonly kind: 'refused'; readonly refusal: Refusal }
  | { readonly kind: 'loaded'; readonly agent: StandingAgent };

const icons = [
  [/triage/, 'triage'],
  [/plan|orchestr|route/, 'plan'],
  [/review/, 'review'],
  [/migrat|database|schema/, 'db'],
  [/analy|investig|search|research/, 'search'],
  [/answer|question/, 'answer'],
  [/bounc|guard|secur/, 'guard'],
  [/fix/, 'fix'],
  [/merg/, 'merge'],
  [/verif|check|test/, 'verify'],
  [/revis|edit|writ/, 'edit'],
] as const satisfies readonly (readonly [RegExp, AgentIcon])[];

const roundStates = {
  completed: 'succeeded',
  cancelled: 'cancelled',
  budget_stopped: 'failed',
  deadline: 'failed',
  failed: 'failed',
  output_incomplete: 'failed',
  lost: 'failed',
} as const satisfies Record<NonNullable<Outcome>, Round['state']>;

const outcomeWords = {
  completed: 'completed',
  cancelled: 'cancelled',
  budget_stopped: 'stopped at its budget',
  deadline: 'past its deadline',
  failed: 'failed',
  output_incomplete: 'output cut short',
  lost: 'lost',
} as const satisfies Record<NonNullable<Outcome>, string>;

/**
 * Writes the share of ended sessions that completed.
 * @param week The agent's week.
 * @returns "67%", or a dash before any session ended.
 */
function successOf(week: Summary['week']): string {
  return week.finished === 0 ? '—' : `${Math.round((week.completed / week.finished) * 100)}%`;
}

/**
 * Maps a page of agents onto the Agents table; every agent defined in the workspace is a standing one.
 * @param list The agents route's answer.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns What the Agents table shows.
 */
export function agentsOf(list: OutputOf<'agentsList'>, now: Date, zone: string): AgentsData {
  return {
    agents: list.agents.map((agent) => ({
      id: agent.name,
      name: agent.name,
      icon: icons.find(([pattern]) => pattern.test(agent.name))?.[1] ?? 'impl',
      group: 'standing',
      role: agent.description,
      runtime: agent.runtime,
      model: agent.model,
      week: {
        sessions: agent.week.sessions,
        finished: agent.week.finished,
        completed: agent.week.completed,
      },
      costCents: agent.week.costCents ?? undefined,
      lastRun: agent.week.lastAt === null ? '—' : startedOf(agent.week.lastAt, now, zone),
    })),
  };
}

/**
 * Turns one session into a round of the agent's recent work, named as its run and linked to it.
 * @param session The session.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The round; an open one is working, with its cost so far.
 */
function roundOf(session: Session, now: Date, zone: string): Round {
  const { outcome } = session;
  return {
    key: session.sessionId,
    state: outcome === null ? 'running' : roundStates[outcome],
    ticket: runNameOf(session),
    href: `/runs/${encodeURIComponent(session.runId)}`,
    title: session.title,
    costCents: session.costCents ?? undefined,
    approximate: outcome === null,
    detail: `${startedOf(session.openedAt, now, zone)} · ${outcome === null ? 'working' : outcomeWords[outcome]}`,
  };
}

/**
 * Builds the estimated cost of an agent's week, in all and per session.
 * @param week The agent's last seven days.
 * @returns The two metrics, or none for a person who may not see costs.
 */
function weekCostOf(week: OutputOf<'agentsGet'>['week']) {
  const cents = week.costCents;
  if (cents === null) return [];
  return [
    { label: 'Est. cost, last 7 days', value: formatCents(cents) },
    {
      label: 'Per session',
      value: week.sessions === 0 ? '—' : formatCents(Math.round(cents / week.sessions)),
      suffix: 'average',
    },
  ];
}

/**
 * Maps one agent onto its page: how it is set up, its week, instructions, skills and sessions.
 * @param detail The agent route's answer.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The standing agent's page.
 */
export function agentPageOf(detail: OutputOf<'agentsGet'>, now: Date, zone: string): StandingAgent {
  const { week } = detail;
  const forced = detail.skills.filter((skill) => skill.forced).length;
  return {
    kind: 'standing',
    id: detail.name,
    name: detail.name,
    file: detail.file,
    setup: [
      { label: 'Runs on', value: `${detail.runtime} · ${detail.model}` },
      { label: 'Tools', value: detail.tools.length === 0 ? 'None' : detail.tools },
      {
        label: 'Memory',
        value: `Project: ${detail.memory.project} · agent: ${detail.memory.agent}`,
      },
      { label: 'Defined in', value: detail.file },
      { label: 'Version', value: detail.definitionSha256.slice(0, 12) },
    ],
    description: detail.description,
    metrics: [
      { label: 'Sessions, last 7 days', value: String(week.sessions) },
      { label: 'Completed', value: successOf(week), suffix: `· of ${week.finished} ended` },
      ...weekCostOf(week),
    ],
    instructions: detail.instructions,
    skills: detail.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      used: [skill.builtIn ? 'Built in' : 'Workspace', ...(skill.forced ? ['forced'] : [])].join(
        ' · ',
      ),
    })),
    skillsNote: `${detail.skills.length}, ${forced} forced by edgar.toml`,
    rounds: detail.sessions.map((session) => roundOf(session, now, zone)),
  };
}

/**
 * Reads every agent, page after page, for the Agents table to page through.
 * shortcut: it stops after 10 pages of 200; page on the server once a workspace keeps more agents.
 * @param client The client for this request.
 * @returns Every agent read, or the refusal.
 */
async function everyAgent(client: Client): Promise<Answer<OutputOf<'agentsList'>>> {
  const first = await client.call('agentsList', { limit: 200 });
  if (!first.ok) return first;
  let { agents, nextCursor: cursor } = first.value;
  for (let read = 1; cursor !== null && read < agentPages; read += 1) {
    const next = await client.call('agentsList', { limit: 200, cursor });
    if (!next.ok) return next;
    agents = [...agents, ...next.value.agents];
    cursor = next.value.nextCursor;
  }
  return { ok: true, value: { ...first.value, agents, nextCursor: cursor } };
}

/**
 * Reads the agents for the Agents screen, which pages through them, and the projects the person sees from the run list.
 * @param client The client for this request.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The table, and the projects; none when the run list is refused.
 */
export async function loadAgents(client: Client, now: Date, zone: string): Promise<AgentsLoad> {
  const [list, runs] = await Promise.all([
    everyAgent(client),
    client.call('runsList', { limit: 1 }),
  ]);
  return {
    agents: remoteOf(list.ok ? { ok: true, value: agentsOf(list.value, now, zone) } : list),
    projects: runs.ok ? runs.value.projects : [],
  };
}

/**
 * Searches the accepted memory of every project the person sees, reading every page, so the tab pages the results in place.
 * @param client The client for this request.
 * @param query The words, trimmed.
 * @returns Every result best first, or the server's refusal.
 */
export async function readMemory(client: Client, query: string): Promise<Answer<MemoryResults>> {
  const pages = await everyPage(async (cursor) =>
    client.call('memoriesSearch', {
      q: query,
      limit: memoryLimit,
      ...(cursor === undefined ? {} : { cursor }),
    }),
  );
  if (!pages.ok) return pages;
  const resultsOf = (page: OutputOf<'memoriesSearch'>): MemoryResults => ({
    query,
    entries: page.memories.map((memory) => ({
      id: memory.memoryId,
      content: memory.content,
      kind: memory.kind,
      project: memory.scope,
      score: memory.score,
    })),
    degraded: page.degraded,
  });
  const [first, ...rest] = pages.value;
  return { ok: true, value: rest.map(resultsOf).reduce(withPage, resultsOf(first)) };
}

/**
 * Turns a search into what the memory tab shows.
 * @param found The results, or the refusal.
 * @returns The results, or the server's sentence.
 */
export function searchedOf(found: Answer<MemoryResults>): Searched {
  return {
    state: 'loaded',
    result: found.ok
      ? { ok: true, value: found.value }
      : { ok: false, error: sentenceOf(found.error) },
  };
}

/**
 * Adds the next page of a memory search under the rows already shown.
 * @param shown The results shown so far.
 * @param next The next page.
 * @returns Every row in order, with the newest page's note on words-only matching when it has one.
 */
export function withPage(shown: MemoryResults, next: MemoryResults): MemoryResults {
  return {
    query: shown.query,
    entries: [...shown.entries, ...next.entries],
    degraded: next.degraded ?? shown.degraded,
  };
}

/**
 * Proposes a memory for a project; it waits until an operator accepts it.
 * @param client The client for this request.
 * @param draft The project and the content.
 * @returns Confirmed, or the server's sentence for the dialog to show.
 */
export async function captureMemory(
  client: Client,
  draft: MemoryDraft,
): Promise<ConfirmationOutcome> {
  return confirmationOf(
    await client.call('memoriesCapture', { project: draft.project, content: draft.content }),
  );
}

/**
 * Reads one agent with its newest 50 sessions for its page, which shows them 10 at a time.
 * shortcut: the page pages through the newest 50 sessions only and All in Runs leads on past them; read further pages from the API once the list pages on the server.
 * @param client The client for this request.
 * @param name The agent's name from the address.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The agent's page, or the refusal that replaces it.
 */
export async function loadAgent(
  client: Client,
  name: string,
  now: Date,
  zone: string,
): Promise<AgentLoad> {
  const detail = await client.call('agentsGet', { name, limit: 50 });
  if (!detail.ok) return { kind: 'refused', refusal: detail.error };
  return { kind: 'loaded', agent: agentPageOf(detail.value, now, zone) };
}
