import type { OutputOf } from '@edgar/contracts';
import type { Banner, ChatMessage, ChatThread, Remote } from '@edgar/ui/screens';
import type { Feed } from '#web/components/shell/feed';

type Change = OutputOf<'events'>['events'][number];
type Messages = OutputOf<'chatMessages'>;

/**
 * Says whether news from the event feed leaves the open thread stale: a change to a run still answering in it, or to the run the thread is about.
 * @param changes The changes the feed named.
 * @param watched The runs the thread waits on and the run it is about.
 * @returns Whether to draw Chat again.
 */
export function answersChanged(changes: readonly Change[], watched: readonly string[]): boolean {
  return changes.some((change) => change.kind === 'run' && watched.includes(change.runId));
}

/**
 * Writes the line over the composer of a run thread whose run still goes: what the run is doing, and what Edgar answers from.
 * @param run The run the open thread is about, or null for the workspace thread.
 * @param name The run's name in the thread list.
 * @returns The line, or undefined for the workspace thread and a run that ended.
 */
export function bannerOf(run: Messages['run'], name: string): Banner | undefined {
  if (run === null) return undefined;
  const text = 'Edgar answers from what it has done so far.';
  switch (run.state) {
    case 'pending':
    case 'claimed':
    case 'running':
      return { tone: 'run', lead: `${name} is running.`, text };
    case 'waiting':
    case 'parked':
      return { tone: 'wait', lead: `${name} waits for a person.`, text };
    case 'succeeded':
    case 'failed':
    case 'cancelled':
      return undefined;
    default:
      run.state satisfies never;
      throw new Error('unreachable');
  }
}

/** What the open thread waits on: the runs still answering, and those plus the run it is about. */
export type Watched = { readonly pending: readonly string[]; readonly watched: readonly string[] };

/**
 * Builds the feed loop of an open thread: it asks to draw Chat again for every change to a watched run, for as long as the loop runs, and at each fresh head while an answer is pending, which catches a change between drawing the page and reading the head.
 * @param io How the loop reads the feed, sees the tab and waits.
 * @param latest What the thread waits on now; the page updates it as it is drawn again.
 * @param request Asks to draw Chat again.
 * @returns The feed for `follow`.
 */
export function threadFeed(
  io: Pick<Feed, 'read' | 'visible' | 'untilVisible' | 'sleep'>,
  latest: () => Watched,
  request: () => void,
): Feed {
  return {
    ...io,
    read: async (after, signal) => {
      const news = await io.read(after, signal);
      if (news !== undefined && after === undefined && latest().pending.length > 0) request();
      return news;
    },
    changed: (changes) => {
      if (answersChanged(changes, latest().watched)) request();
    },
    resumed: () => undefined,
  };
}

/** A message the browser sent that the page does not show yet. */
export type Sending = {
  readonly id: string;
  readonly text: string;
  /** The thread that was open when it was sent; it shows only there. */
  readonly threadId: string | undefined;
};

/**
 * Adds the messages still being sent to the open thread, each marked as sending and followed by Edgar thinking, until the page shows them.
 * @param thread The open thread.
 * @param sending The messages sent from this page.
 * @returns The thread with the ones it lacks at the end.
 */
export function withSending(
  thread: Remote<ChatThread, 'unavailable'>,
  sending: readonly Sending[],
): Remote<ChatThread, 'unavailable'> {
  if (thread.state === 'loading' || !thread.result.ok) return thread;
  const value = thread.result.value;
  if (value.kind === 'expired') return thread;
  const shown = new Set(value.messages.map((message) => message.id));
  const extra = sending.flatMap((message): ChatMessage[] =>
    shown.has(message.id)
      ? []
      : [
          {
            kind: 'mine',
            id: message.id,
            text: message.text,
            time: '',
            receipt: { kind: 'sending', text: 'Sending' },
          },
          {
            kind: 'agent',
            id: `${message.id}:answer`,
            name: 'Edgar',
            meta: '',
            state: 'working',
            blocks: [],
          },
        ],
  );
  if (extra.length === 0) return thread;
  return {
    state: 'loaded',
    result: { ok: true, value: { ...value, messages: [...value.messages, ...extra] } },
  };
}
