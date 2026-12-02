import { atLeast } from '@edgar/core';
import type { Evidence, Investigated, WindowFinding } from './evidence';

/** How many kinds of line one window files at most; the rest are named as a gap, and are filed when they are seen again. */
const fileLimit = 10;

/** What a filed card says in place of an agent's words. */
const unread =
  'Filed from the lines as they are. No agent has read them, and no one works on it yet.';

/**
 * Writes one kind of line as a finding: its title is the service and the first line of text, and a kind whose incident is still open is that incident seen again.
 * @param line The kind of line.
 * @param open The incidents still open.
 * @returns The finding.
 */
function findingOf(line: Evidence['lines'][number], open: Evidence['open']): WindowFinding {
  const incident = open.find((entry) => entry.fingerprint === line.fingerprint);
  const { ref, fingerprint, service, first, last, seen, sample } = line;
  const head = sample.split('\n')[0] ?? '';
  return {
    fingerprint,
    status: incident === undefined ? 'new' : 'seen_again',
    incident: incident?.target ?? null,
    title: Array.from(`${service || 'unknown service'}: ${head}`)
      .slice(0, 200)
      .join(''),
    description: unread,
    service: service || 'unknown service',
    severity: 'error',
    seen,
    evidence: [{ ref, first, last, sample }],
  };
}

/**
 * Turns a window's lines into findings with no agent: one for each kind of line that is an error or worse, the most seen first, up to the limit; what the limit left out is named as a gap.
 * @param evidence What the window's logs hold.
 * @returns The findings, the counts and the gaps.
 */
export function unreadFindings(evidence: Evidence): Investigated {
  const kinds = evidence.lines
    .filter((line) => atLeast(line.severity, 'error'))
    .toSorted((one, other) => other.seen - one.seen);
  const findings = kinds.slice(0, fileLimit).map((line) => findingOf(line, evidence.open));
  const left = kinds.length - findings.length;
  const { source, since, until } = evidence.input;
  return {
    input: evidence.input,
    summary: `${kinds.length} kinds of error in ${source} from ${since} to ${until}.`,
    findings,
    gaps: [
      ...evidence.gaps,
      ...(left === 0 ? [] : [`file_limit: ${left} more kinds of error were not filed`]),
    ],
  };
}
