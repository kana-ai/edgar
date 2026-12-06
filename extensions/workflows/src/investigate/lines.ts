import { atLeast } from '@edgar/core';
import { createHash } from 'node:crypto';
import type { Evidence, Investigated, OpenIncident, WindowFinding } from './evidence';

/** How many kinds of line one window files at most when its source sets no daily cap; the rest are named as a gap, and are filed when they are seen again. */
const fileLimit = 10;

/** The most findings a capped window keeps beside its collector, so the findings stay within their limit of 50. */
const keptLimit = 49;

/** The most evidence lines the collector carries. */
const collectorEvidence = 10;

/** What a filed card says in place of an agent's words. */
const unread =
  'Filed from the lines as they are. No agent has read them, and no one works on it yet.';

/**
 * Names the collector of one log source on one day: the one incident that gathers the new findings past the source's daily cap.
 * @param source The log source's mount id.
 * @param day The day, as YYYY-MM-DD.
 * @returns Sixteen hex characters of the sha256 of the source and the day.
 */
export function collectorPrint(source: string, day: string): string {
  return createHash('sha256')
    .update(`collector\n${source}\n${day}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

/**
 * Gathers the findings past the daily cap into the day's one collector: a new card, or an occurrence on the collector still open.
 * @param over The findings past the cap.
 * @param input The window.
 * @param open The incidents still open.
 * @returns The collector's finding, which names each finding it gathers and how often it was seen.
 */
export function collectorFinding(
  over: readonly WindowFinding[],
  input: Investigated['input'],
  open: readonly OpenIncident[],
): WindowFinding {
  const day = input.until.slice(0, 10);
  const fingerprint = collectorPrint(input.source, day);
  const incident = open.find((entry) => entry.fingerprint === fingerprint);
  const named = over.map((finding) => `- ${finding.title} (seen ${finding.seen} times)`);
  const text = ['More faults came than the daily cap allows, so each is named here:', ...named];
  return {
    fingerprint,
    status: incident === undefined ? 'new' : 'seen_again',
    incident: incident?.target ?? null,
    title: `${input.source} is unhealthy: more faults than the daily cap on ${day}`,
    description: Array.from(text.join('\n')).slice(0, 4000).join(''),
    service: 'many services',
    severity: over.some((finding) => finding.severity === 'error') ? 'error' : 'warning',
    seen: over.reduce((total, finding) => total + finding.seen, 0),
    evidence: over.flatMap((finding) => finding.evidence).slice(0, collectorEvidence),
  };
}

/**
 * Keeps a window's findings within the room its day's cap leaves: a finding on an open incident is an occurrence and always kept, a new one takes the room left, and every other new finding is gathered onto the day's one collector. With no room given, the source sets no cap and the findings stay as they are.
 * @param found The window's findings.
 * @param evidence How many new cards the day still allows, and the incidents still open.
 * @returns The findings, with at most one collector.
 */
export function capped(
  found: Investigated,
  evidence: Pick<Evidence, 'room' | 'open'>,
): Investigated {
  if (evidence.room === undefined) return found;
  let room = evidence.room;
  const kept: WindowFinding[] = [];
  const over: WindowFinding[] = [];
  for (const finding of found.findings) {
    const fits = finding.status === 'seen_again' || room > 0;
    if (!fits || kept.length >= keptLimit) {
      over.push(finding);
      continue;
    }
    kept.push(finding);
    if (finding.status === 'new') room -= 1;
  }
  if (over.length === 0) return found;
  return { ...found, findings: [...kept, collectorFinding(over, found.input, evidence.open)] };
}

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
 * Turns a window's lines into findings with no agent: one for each kind of line that is an error or worse, the most seen first. A source with a daily cap files them within the cap and gathers the rest onto its collector; any other source files up to the limit and names what it left out as a gap.
 * @param evidence What the window's logs hold.
 * @returns The findings, the counts and the gaps.
 */
export function unreadFindings(evidence: Evidence): Investigated {
  const kinds = evidence.lines
    .filter((line) => atLeast(line.severity, 'error'))
    .toSorted((one, other) => other.seen - one.seen);
  const limit = evidence.room === undefined ? fileLimit : kinds.length;
  const findings = kinds.slice(0, limit).map((line) => findingOf(line, evidence.open));
  const left = kinds.length - findings.length;
  const { source, since, until } = evidence.input;
  return capped(
    {
      input: evidence.input,
      summary: `${kinds.length} kinds of error in ${source} from ${since} to ${until}.`,
      findings,
      gaps: [
        ...evidence.gaps,
        ...(left === 0 ? [] : [`file_limit: ${left} more kinds of error were not filed`]),
      ],
    },
    evidence,
  );
}
