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

/** One page of a memory search, and the cursor of the next page, null on the last. */
export type MemoryPage = { readonly results: MemoryResults; readonly nextCursor: string | null };

/** The memory tab's last search, and the cursor of its next page. */
export type Searched = {
  readonly memory: Remote<MemoryResults, string>;
  readonly next: string | null;
};

/** The most memories one search page reads. */
const memoryLimit = 20;

/** The most agent pages read for one screen: 2,000 agents. */
const agentPages = 10;

/** One agent's page, or the refusal that replaces it. */
export type AgentLoad =
  | { readonly kind: 'refused'; readonly refusal: Refusal }
  | { readonly kind: 'loaded'; readonly agent: StandingAgent };

const icons = [
  [/triage/, 'triage'],
  [/plan/, 'plan'],
  [/review/, 'review'],
  [/migrat|database|schema/, 'db'],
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
      runsOn: `${agent.runtime} · ${agent.model}`,
      runsThisWeek: agent.week.sessions,
      success: successOf(agent.week),
      costCents: agent.week.costCents,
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
    costCents: session.costCents,
    approximate: outcome === null,
    detail: `${startedOf(session.openedAt, now, zone)} · ${outcome === null ? 'working' : outcomeWords[outcome]}`,
  };
}

/**
 * Maps one agent onto its page: the definition in the meta line, its week, instructions, skills and sessions.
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
    meta: [
      { text: detail.file, strong: true },
      { text: ` · runs on ${detail.runtime}, ${detail.model}` },
      { text: ` · tools ${detail.tools.join(', ') || 'none'}` },
      { text: ` · memory: project ${detail.memory.project}, agent ${detail.memory.agent}` },
      { text: ` · sha256 ${detail.definitionSha256.slice(0, 12)}` },
    ],
    description: detail.description,
    metrics: [
      { label: 'Sessions, last 7 days', value: String(week.sessions) },
      { label: 'Completed', value: successOf(week), suffix: `· of ${week.finished} ended` },
      { label: 'Cost, last 7 days', value: formatCents(week.costCents) },
      {
        label: 'Per session',
        value: week.sessions === 0 ? '—' : formatCents(Math.round(week.costCents / week.sessions)),
        suffix: 'average',
      },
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
 * Searches the accepted memory of every project the person sees, one page at a time.
 * @param client The client for this request.
 * @param query The words, trimmed.
 * @param cursor The cursor the page before gave, or undefined for the first page.
 * @returns The page of results best first, or the server's refusal.
 */
export async function readMemory(
  client: Client,
  query: string,
  cursor: string | undefined,
): Promise<Answer<MemoryPage>> {
  const found = await client.call('memoriesSearch', {
    q: query,
    limit: memoryLimit,
    ...(cursor === undefined ? {} : { cursor }),
  });
  if (!found.ok) return found;
  const { memories, nextCursor, degraded } = found.value;
  const entries = memories.map((memory) => ({
    id: memory.memoryId,
    content: memory.content,
    kind: memory.kind,
    project: memory.scope,
    score: memory.score,
  }));
  return { ok: true, value: { results: { query, entries, degraded }, nextCursor } };
}

/**
 * Turns a first search page into what the memory tab shows.
 * @param page The page, or the refusal.
 * @returns The results and the next cursor, or the server's sentence with no next page.
 */
export function searchedOf(page: Answer<MemoryPage>): Searched {
  return page.ok
    ? {
        memory: { state: 'loaded', result: { ok: true, value: page.value.results } },
        next: page.value.nextCursor,
      }
    : {
        memory: { state: 'loaded', result: { ok: false, error: sentenceOf(page.error) } },
        next: null,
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
 * Reads one agent with its newest 20 sessions for its page.
 * shortcut: the kit's rounds list has no pager, so the newest 20 sessions are shown and All in Runs leads on; page through once the list takes a Load more.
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
  const detail = await client.call('agentsGet', { name, limit: 20 });
  if (!detail.ok) return { kind: 'refused', refusal: detail.error };
  return { kind: 'loaded', agent: agentPageOf(detail.value, now, zone) };
}
