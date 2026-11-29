import type { Client, Outcome, OutputOf } from '@edgar/contracts';
import type { FilterChoices, FilterNotes, Remote, RunsData } from '@edgar/ui/screens';
import type { RunsAddress } from '#web/library/rules/address';
import { remoteOf } from '#web/library/rules/outcome';
import { choicesOf, queryOf, runsOf } from '#web/library/rules/runs';

/** The Runs table, with its page and the count of each tab, what each filter offers, and why a filter offers less when its choices did not load. */
export type RunsLoad = {
  readonly runs: Remote<RunsData, 'unavailable'>;
  readonly choices: FilterChoices;
  readonly notes: FilterNotes;
};

/** What Started by says when the workspace's members did not load, so it offers only Me. */
const membersUnread = 'Other people didn’t load. Reload the page to try again.';

/** The page when the tab and the filters leave no run to match. */
const nothing: Outcome<OutputOf<'runsList'>> = {
  ok: true,
  value: {
    runs: [],
    nextCursor: null,
    total: 0,
    counts: { all: 0, queued: 0, running: 0, waiting: 0, failed: 0 },
    projects: [],
  },
};

/**
 * Reads one page of the Runs table for the tab, ticket, filters and page in the address, with the members a filter offers.
 * @param client The client for this request.
 * @param address The tab, ticket, filters and page.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The table and the filter choices.
 */
export async function loadRuns(
  client: Client,
  address: RunsAddress,
  now: Date,
  zone: string,
): Promise<RunsLoad> {
  const query = queryOf(address, now);
  const [page, members] = await Promise.all([
    query === null ? nothing : client.call('runsList', query),
    client.call('members', { limit: 200 }),
  ]);
  const emails = members.ok ? members.value.members.map((member) => member.email) : [];
  return {
    runs: remoteOf(page.ok ? { ok: true, value: runsOf(page.value, address, now, zone) } : page),
    choices: choicesOf(page.ok ? page.value : undefined, emails, address),
    notes: members.ok ? {} : { startedBy: membersUnread },
  };
}
