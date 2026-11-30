import type { OutputOf, RunState } from '@edgar/contracts';
import { formatCents, formatDuration } from '@edgar/ui/data-display';
import type { Block, ChatMessage, ChatThread, ToolCallRow, ToolGroup } from '@edgar/ui/screens';
import { clockOf } from '#web/library/rules/format';
import { byDay } from './days';

type Messages = OutputOf<'chatMessages'>;
type Message = Messages['messages'][number];
type Answer = NonNullable<Message['answer']>;

/** Questions a first visit offers; they read the person's own workspace, never demo data. */
const examples = [
  'What is running right now?',
  'Why did the last failed run fail?',
  'What did runs cost this week?',
];

const finished: ReadonlySet<RunState> = new Set(['succeeded', 'failed', 'cancelled']);
/**
 * Says how a run that ended without an answer ended.
 * @param message The message.
 * @param state The run's state.
 * @returns The state line, or undefined while the run goes.
 */
function endOf(message: Message, state: RunState): Block | undefined {
  switch (state) {
    case 'pending':
    case 'claimed':
    case 'running':
    case 'waiting':
      return undefined;
    case 'succeeded':
    case 'failed':
      return {
        kind: 'state',
        tone: 'failed',
        lead: 'No answer.',
        text: message.failure ?? 'The run ended without one.',
      };
    case 'cancelled':
      return {
        kind: 'state',
        tone: 'stopped',
        lead: 'Stopped.',
        text: 'The run was cancelled before it answered.',
      };
    case 'parked':
      return {
        kind: 'state',
        tone: 'stopped',
        lead: 'Parked.',
        text: message.failure ?? 'The run waits for a person.',
      };
    default:
      state satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Says how a tool call went: how long it ran, that it failed, or that it has no result.
 * @param call The call.
 * @returns The meta line of its row.
 */
function metaOf(call: Answer['tools'][number]): string {
  if (call.outcome === 'error') return 'failed';
  if (call.outcome !== 'ok') return 'no result';
  return call.durationMs === null ? '' : formatDuration(call.durationMs / 1000);
}

/**
 * Writes one tool call as a row: what it worked on, and how it went.
 * @param call The call.
 * @returns The row; a shell call is a command, anything else reads.
 */
function callOf(call: Answer['tools'][number]): ToolCallRow {
  return {
    kind: call.tool.startsWith('shell') ? 'command' : 'file',
    name: call.summary ?? call.tool,
    meta: metaOf(call),
  };
}

/**
 * Shows how Edgar worked on an answer as one folded step, "Worked for 23s", that opens to each tool call and each source it named.
 * @param messageId The message the answer belongs to.
 * @param answer The answer.
 * @returns The step, or none when the run recorded no time, no call and no source.
 */
function workedOf(messageId: string, answer: Answer): readonly Block[] {
  const { tools, sources } = answer;
  const groups: ToolGroup[] = [];
  if (tools.length > 0)
    groups.push({
      title: `${tools.length} ${tools.length === 1 ? 'tool call' : 'tool calls'}`,
      took: '',
      calls: tools.map(callOf),
    });
  if (sources.length > 0)
    groups.push({
      title: `Read ${sources.length} ${sources.length === 1 ? 'source' : 'sources'}`,
      took: '',
      calls: sources.map((name) => ({ kind: 'file', name, meta: '' })),
    });
  const took = answer.tookMs === null ? '' : formatDuration(answer.tookMs / 1000);
  if (took === '' && groups.length === 0) return [];
  const summary =
    took === '' ? groups.map((group) => group.title).join(' · ') : `Worked for ${took}`;
  return [{ kind: 'tool', id: `${messageId}:worked`, summary, took: '', groups }];
}

/**
 * Builds Edgar's reply to one message: the answer with how it worked once the run succeeded, working while it goes, or how it ended.
 * @param message The message.
 * @returns The reply.
 */
function replyOf(message: Message): ChatMessage {
  const base = { kind: 'agent', id: `${message.messageId}:answer`, name: 'Edgar' } as const;
  const meta =
    message.costCents !== null && message.costCents > 0
      ? `Est. ${formatCents(message.costCents)}`
      : '';
  if (message.state === null)
    return { ...base, meta, blocks: [{ kind: 'note', text: 'This answer is past retention.' }] };
  const { answer } = message;
  if (answer !== null) {
    const blocks: Block[] = [...workedOf(message.messageId, answer)];
    blocks.push({ kind: 'text', text: answer.text });
    if (!answer.sure)
      blocks.push({ kind: 'note', text: 'Not sure: check this before you rely on it.' });
    return { ...base, meta, blocks };
  }
  const end = endOf(message, message.state);
  return end === undefined
    ? { ...base, meta, state: 'working', blocks: [] }
    : { ...base, meta, blocks: [end] };
}

/**
 * Maps one thread page onto the kit's thread: each day's messages under that day, and each question as the person's message followed by Edgar's reply; no page is the empty workspace thread a new person sees. The workspace thread shows its estimated spend only when it has messages and every one carries a cost, which edgard sends only to an Admin.
 * @param page The messages edgard sent, oldest first, or undefined when the person has no workspace thread yet.
 * @param now The moment the page is drawn.
 * @param zone The zone times are shown in.
 * @returns The thread.
 */
export function threadOf(page: Messages | undefined, now: Date, zone: string): ChatThread {
  const items = page?.messages ?? [];
  const messages = byDay(items, (message) => message.createdAt, now, zone).flatMap(
    (day): ChatMessage[] => [
      { kind: 'divider', id: `day:${day.label}`, text: day.label },
      ...day.items.flatMap((message): ChatMessage[] => [
        {
          kind: 'mine',
          id: message.messageId,
          text: message.text,
          time: clockOf(message.createdAt, zone),
        },
        replyOf(message),
      ]),
    ],
  );
  const run = page?.run ?? null;
  if (run !== null) return { kind: 'run', line: `in **${run.project}**`, messages };
  const costs = items.flatMap((message) => (message.costCents === null ? [] : [message.costCents]));
  const spent = costs.reduce((sum, cost) => sum + cost, 0);
  const shown = items.length > 0 && costs.length === items.length;
  const spend = shown ? `This thread, est. **${formatCents(spent)}**` : undefined;
  return { kind: 'workspace', spend, messages, examples };
}
/**
 * Lists the runs of a thread page still answering, which the page waits on.
 * @param page The messages.
 * @returns Their run ids.
 */
export function pendingOf(page: Messages): readonly string[] {
  return page.messages.flatMap((message) =>
    message.runId === null ||
    message.state === null ||
    finished.has(message.state) ||
    message.state === 'parked'
      ? []
      : [message.runId],
  );
}
