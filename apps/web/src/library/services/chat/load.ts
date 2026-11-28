import type { Client } from '@edgar/contracts';
import {
  WORKSPACE,
  type Banner,
  type ChatThread,
  type Remote,
  type ThreadList,
} from '@edgar/ui/screens';
import { bannerOf } from './live';
import { type MentionsShown, mentionsOf } from './mentions';
import { pendingOf, threadOf } from './messages';
import { threadListOf } from './threads';

/** Chat's address: the open thread's id, or undefined for the workspace thread. */
export type ChatAddress = { readonly thread: string | undefined };
/** What the Chat page draws: the thread list, the open thread, the kit's name for it, the run it is about, the runs it waits on, the line over the composer, and the # menu. */
export type ChatLoad = {
  readonly threads: Remote<ThreadList, 'unavailable'>;
  readonly thread: Remote<ChatThread, 'unavailable'>;
  readonly selected: string;
  readonly threadIds: Readonly<Record<string, string>>;
  readonly threadId: string | undefined;
  readonly runId: string | undefined;
  readonly pending: readonly string[];
  readonly banner: Banner | undefined;
  readonly mentions: MentionsShown;
};
const unavailable = { state: 'loaded', result: { ok: false, error: 'unavailable' } } as const;

/**
 * Reads the person's threads, the open one's newest messages and the recent runs for the # menu.
 * shortcut: the thread shows its newest 50 messages and the list its 50 most recent threads, since the kit has no Load older; page back with nextCursor once it does.
 * @param client The client for this request.
 * @param address The open thread.
 * @param now The moment the page is drawn.
 * @param zone The zone times are shown in.
 * @returns What the Chat page draws.
 */
export async function loadChat(
  client: Client,
  address: ChatAddress,
  now: Date,
  zone: string,
): Promise<ChatLoad> {
  const [page, runs] = await Promise.all([
    client.call('chatThreads', { limit: 50 }),
    client.call('runsList', { limit: 50 }),
  ]);
  const mentions = mentionsOf(runs.ok ? runs.value.runs : []);
  const empty = {
    selected: WORKSPACE,
    threadIds: {},
    threadId: undefined,
    runId: undefined,
    pending: [],
    banner: undefined,
    mentions,
  };
  if (!page.ok) return { ...empty, threads: unavailable, thread: unavailable };
  const shown = threadListOf(page.value, now, zone);
  const open =
    page.value.threads.find((thread) => thread.threadId === address.thread) ??
    page.value.threads.find((thread) => thread.run === null);
  const threads = { state: 'loaded', result: { ok: true, value: shown.list } } as const;
  if (open === undefined)
    return {
      ...empty,
      threadIds: shown.threadIds,
      threads,
      thread: { state: 'loaded', result: { ok: true, value: threadOf(undefined, now, zone) } },
    };
  const read = await client.call('chatMessages', { threadId: open.threadId, limit: 50 });
  const selected =
    Object.entries(shown.threadIds).find(([, id]) => id === open.threadId)?.[0] ?? WORKSPACE;
  return {
    threads,
    thread: read.ok
      ? { state: 'loaded', result: { ok: true, value: threadOf(read.value, now, zone) } }
      : unavailable,
    selected,
    threadIds: shown.threadIds,
    threadId: open.threadId,
    runId: open.run?.runId,
    pending: read.ok ? pendingOf(read.value) : [],
    banner: read.ok ? bannerOf(read.value.run, selected) : undefined,
    mentions,
  };
}
