import type { Client, Outcome } from '@edgar/contracts';

/** What an alert issue id from a link of the previous console may hold; any other text names no issue. */
const issueShape = /^[A-Za-z0-9_.-]{1,80}$/;

/**
 * Finds the page of an alert issue a link of the previous console names, as `/g/<id>`: the newest run the reader sees whose ticket is the id or ends in `:<id>`, as a feeder that reads several places writes `<place>:<id>`.
 * shortcut: it reads the newest 50 runs whose ticket, card key or title holds the id; ask edgard for the ticket's suffix once a route takes one.
 * @param client The client for this request.
 * @param issue The id from the link.
 * @returns The run page's address, null when no run the reader sees worked on the issue, or why edgard refused.
 */
export async function alertPage(client: Client, issue: string): Promise<Outcome<string | null>> {
  if (!issueShape.test(issue)) return { ok: true, value: null };
  const page = await client.call('runsList', { search: issue, limit: 50 });
  if (!page.ok) return page;
  const run = page.value.runs.find(
    (candidate) => candidate.ticket === issue || candidate.ticket.endsWith(`:${issue}`),
  );
  return { ok: true, value: run === undefined ? null : `/runs/${encodeURIComponent(run.runId)}` };
}
