import type { OutputOf } from '@edgar/contracts';
import {
  WORKSPACE,
  type Remote,
  type ThreadDay,
  type ThreadList,
  type ThreadRow,
} from '@edgar/ui/screens';
import { clockOf, startedOf } from '#web/library/rules/format';
import { byDay } from './days';
import { namesOf } from './mentions';

type Threads = OutputOf<'chatThreads'>;

/** The thread list as the kit draws it, and the thread id behind each row the kit names. */
export type ThreadsShown = {
  readonly list: ThreadList;
  readonly threadIds: Readonly<Record<string, string>>;
};
/**
 * Maps the person's threads onto the kit's list: the workspace thread pinned, then run threads under the day they last moved, newest first, each with its clock.
 * @param page The threads edgard sent, newest activity first.
 * @param now The moment the page is drawn.
 * @param zone The zone times are shown in.
 * @returns The list and the thread behind each row.
 */
export function threadListOf(page: Threads, now: Date, zone: string): ThreadsShown {
  const names = namesOf(page.threads.flatMap((thread) => thread.run ?? []));
  const workspace = page.threads.find((thread) => thread.run === null);
  const threadIds: Record<string, string> = {};
  if (workspace !== undefined) threadIds[WORKSPACE] = workspace.threadId;
  const rows = page.threads.flatMap((thread) => {
    const name = thread.run === null ? undefined : names.get(thread.run.runId);
    if (thread.run === null || name === undefined) return [];
    threadIds[name] = thread.threadId;
    const row: ThreadRow = {
      ticket: name,
      run: thread.run.runId,
      state: thread.run.state,
      title: thread.run.title,
      line: thread.last,
      time: clockOf(thread.updatedAt, zone),
    };
    return [{ row, at: thread.updatedAt }];
  });
  const days = byDay(rows, (entry) => entry.at, now, zone).map((day): ThreadDay => ({
    label: day.label,
    rows: day.items.map((entry) => entry.row),
  }));
  return {
    list: {
      workspace: {
        last: workspace?.last ?? 'Ask about your workspace',
        time: workspace === undefined ? '' : startedOf(workspace.updatedAt, now, zone),
      },
      days,
    },
    threadIds,
  };
}
/**
 * Keeps the run threads whose ticket, title or last message holds the search, case aside, and the days that still hold one; the workspace thread stays pinned.
 * @param threads The thread list.
 * @param query The search.
 * @returns The list with the matching run threads.
 */
export function matchingThreads(
  threads: Remote<ThreadList, 'unavailable'>,
  query: string,
): Remote<ThreadList, 'unavailable'> {
  const wanted = query.trim().toLowerCase();
  if (wanted === '' || threads.state === 'loading' || !threads.result.ok) return threads;
  const keep = (row: ThreadRow) =>
    `${row.ticket} ${row.title} ${row.line}`.toLowerCase().includes(wanted);
  const list = threads.result.value;
  const days = list.days.flatMap((day) => {
    const rows = day.rows.filter(keep);
    return rows.length === 0 ? [] : [{ label: day.label, rows }];
  });
  return { state: 'loaded', result: { ok: true, value: { ...list, days } } };
}
