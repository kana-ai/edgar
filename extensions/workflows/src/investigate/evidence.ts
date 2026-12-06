import {
  err,
  fence,
  fingerprint,
  ok,
  problem,
  readBytes,
  severities,
  sweepBytes,
  untrusted,
  type LogCursor,
  type LogEntry,
  type LogPage,
  type LogSource,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { Jump } from '@edgar/engine';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { errors } from '../error';
import { reask, stop, type Stop } from '../shared/state';
import { reread, type Reply } from '../shared/reply';
import { prose } from '../shared/messages';
import { capped } from './lines';

const groupLimit = 100;
const openLimit = 100;
const sampleCharacters = 500;
const readLimit = 1000;
const pageLimit = 20;
const promptBytes = 65_536;
const stamp = z.string().min(1).max(64);

/** The window a run investigates: the log source's mount, the tracker its findings go to, and the time range. */
export const WindowInput = z.strictObject({
  source: z.string().min(1).max(64),
  tracker: z.string().min(1).max(64),
  since: z.iso.datetime(),
  until: z.iso.datetime(),
});
/** The window a run investigates. */
export type WindowInput = z.infer<typeof WindowInput>;

/** An evidence reference: `<source>:<timestamp>:<line hash>`, the source's mount, the first line's timestamp, and 8 hex characters of the sha256 of that line's text. */
export const EvidenceRef = z
  .string()
  .max(140)
  .regex(/^[a-z0-9][a-z0-9-]{0,62}:\S{1,64}:[0-9a-f]{8}$/, 'use a reference from the evidence');

/** One kind of log line the window holds: its reference for the agent, its incident fingerprint, when and how often it was seen, and one sample, which stays untrusted. */
const EvidenceLine = z.strictObject({
  ref: EvidenceRef,
  fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  service: z.string().max(200),
  severity: z.enum(severities),
  first: stamp,
  last: stamp,
  seen: z.int().min(1),
  sample: z.string().max(sampleCharacters),
});
/** One kind of log line the window holds. */
type EvidenceLine = z.infer<typeof EvidenceLine>;

/** An incident the tracker still has open: its fingerprint, its card's title, which stays untrusted, and the card. */
export const OpenIncident = z.strictObject({
  fingerprint: EvidenceLine.shape.fingerprint,
  title: z.string().max(500),
  target: z.string().min(1).max(200),
});
/** An incident the tracker still has open. */
export type OpenIncident = z.infer<typeof OpenIncident>;

/** What the window's logs hold, the bytes the read skipped for good, the incidents still open, and, when the source has a daily cap, how many new cards the day still allows. */
export const Evidence = z.strictObject({
  input: WindowInput,
  lines: z.array(EvidenceLine).max(groupLimit),
  gaps: z.array(z.string().max(500)).max(100),
  open: z.array(OpenIncident).max(openLimit),
  room: z.int().min(0).optional(),
  reask,
});
/** What the window's logs hold. */
export type Evidence = z.infer<typeof Evidence>;

/** The investigator's reply: a summary of the window, one finding per root cause with the fingerprint of one of the lines it cites, and what it could not see. */
export const WindowReport = z.strictObject({
  summary: prose(2000),
  findings: z
    .array(
      z.strictObject({
        fingerprint: EvidenceLine.shape.fingerprint,
        title: prose(200),
        description: prose(4000),
        service: prose(200),
        severity: z.enum(['error', 'warning']),
        evidence: z.array(EvidenceRef).min(1).max(20),
        seen: z.int().min(0),
      }),
    )
    .max(50),
  gaps: z.array(z.string().max(500)).max(50),
});
/** The investigator's reply. */
export type WindowReport = z.infer<typeof WindowReport>;

/** One finding Edgar files: its incident fingerprint, whether it is new or an open incident seen again (with that incident's card), what the agent wrote, and the evidence lines it rests on, counted from the logs. */
export const WindowFinding = z.strictObject({
  fingerprint: EvidenceLine.shape.fingerprint,
  status: z.enum(['new', 'seen_again']),
  incident: z.string().min(1).max(200).nullable(),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(4000),
  service: z.string().min(1).max(200),
  severity: z.enum(['error', 'warning']),
  seen: z.int().min(1),
  evidence: z.array(EvidenceLine.pick({ ref: true, first: true, last: true, sample: true })),
});
/** One finding Edgar files. */
export type WindowFinding = z.infer<typeof WindowFinding>;

/** The findings of a window, one per fingerprint, the agent's summary, and every gap the read and the agent named. */
export const Investigated = z.strictObject({
  input: WindowInput,
  summary: WindowReport.shape.summary,
  findings: z.array(WindowFinding).max(50),
  gaps: Evidence.shape.gaps,
});
/** The findings of a window. */
export type Investigated = z.infer<typeof Investigated>;

/** What a read tallied so far: the kinds of line by fingerprint, the kinds past the limit, and the gaps. */
interface Tally {
  readonly kinds: Map<string, Omit<EvidenceLine, 'ref'>>;
  readonly dropped: Set<string>;
  readonly gaps: Set<string>;
}

/**
 * Counts one log line into its kind, or into the dropped kinds once the limit is reached.
 * @param tally The tally; updated.
 * @param entry The line.
 */
function count(tally: Tally, entry: LogEntry): void {
  const key = fingerprint(entry);
  const known = tally.kinds.get(key);
  if (known === undefined && tally.kinds.size >= groupLimit) {
    tally.dropped.add(key);
    return;
  }
  const at = entry.timestamp;
  const worse =
    known === undefined || severities.indexOf(entry.severity) > severities.indexOf(known.severity);
  tally.kinds.set(key, {
    fingerprint: key,
    service: Array.from(known?.service ?? entry.service)
      .slice(0, 200)
      .join(''),
    severity: worse ? entry.severity : known.severity,
    first: known === undefined || Date.parse(at) < Date.parse(known.first) ? at : known.first,
    last: known === undefined || Date.parse(at) > Date.parse(known.last) ? at : known.last,
    seen: (known?.seen ?? 0) + 1,
    sample: known?.sample ?? Array.from(entry.text).slice(0, sampleCharacters).join(''),
  });
}

/**
 * Adds one page to the tally: its lines and its gaps.
 * @param tally The tally; updated.
 * @param page The page.
 */
function take(tally: Tally, page: LogPage): void {
  for (const entry of page.entries) count(tally, entry);
  for (const gap of page.gaps) tally.gaps.add(`${gap.where}: ${gap.reason}`);
}

/**
 * Names one evidence line by its source, its first timestamp and a hash of its sample.
 * @param source The source's mount.
 * @param kind The line's kind.
 * @returns The reference.
 */
function refOf(source: string, kind: Omit<EvidenceLine, 'ref'>): string {
  const hash = createHash('sha256').update(kind.sample, 'utf8').digest('hex').slice(0, 8);
  return `${source}:${kind.first.replace(/\s+/g, '_')}:${hash}`;
}

/**
 * Turns the tally into evidence lines in the order first seen, with a gap for the dropped kinds.
 * @param tally The tally.
 * @param input The window.
 * @returns The evidence, with no open incidents yet.
 */
function finish(tally: Tally, input: WindowInput): Evidence {
  const dropped =
    tally.dropped.size === 0
      ? []
      : [`line_limit: ${tally.dropped.size} more kinds of line were not kept`];
  return {
    input,
    lines: [...tally.kinds.values()].map((kind) => ({ ref: refOf(input.source, kind), ...kind })),
    gaps: [...tally.gaps, ...dropped],
    open: [],
  };
}

/**
 * Reads a window of a log source from warnings up, page after page within the sweep's byte budget, grouping lines by incident fingerprint; what the budget or the page limit cut is named as a gap, never hidden.
 * @param source The log source.
 * @param input The window.
 * @param signal Cancels the read.
 * @returns The evidence, or the read's failure.
 */
export async function readWindow(
  source: LogSource,
  input: WindowInput,
  signal: AbortSignal,
): Promise<Result<Evidence, ProviderError>> {
  const tally: Tally = { kinds: new Map(), dropped: new Set(), gaps: new Set() };
  let cursor: LogCursor | null = null;
  let spent = 0;
  for (let pages = 0; pages < pageLimit; pages += 1) {
    const page = await source.read({
      since: input.since,
      until: input.until,
      minSeverity: 'warning',
      cursor,
      limit: readLimit,
      maxBytes: Math.min(readBytes, sweepBytes - spent),
      signal,
    });
    if (!page.ok) return page;
    take(tally, page.value);
    spent += page.value.bytes;
    if (page.value.complete || page.value.cursor === null) return ok(finish(tally, input));
    if (spent >= sweepBytes) {
      tally.gaps.add(
        `byte_limit: the window holds more than ${sweepBytes} bytes; the rest was not read`,
      );
      return ok(finish(tally, input));
    }
    cursor = page.value.cursor;
  }
  tally.gaps.add(`source_limit: the read stopped after ${pageLimit} pages`);
  return ok(finish(tally, input));
}

/**
 * Writes each kind of line of the evidence as one prompt line: its reference, fingerprint, severity, service, count, time range and sample.
 * @param evidence The evidence.
 * @returns The lines, still untrusted.
 */
export function evidenceLines(evidence: Pick<Evidence, 'lines'>): readonly string[] {
  return evidence.lines.map(
    (line) =>
      `${line.ref} fingerprint ${line.fingerprint} ${line.severity} ${line.service} seen ${line.seen} from ${line.first} to ${line.last}: ${line.sample}`,
  );
}

/** The reply shape the investigator's prompt asks for, word for word. */
const replyShape =
  '{"summary": string, "findings": [{"fingerprint": string, "title": string, "description": string, "service": string, "severity": "error" | "warning", "evidence": [string], "seen": number}], "gaps": [string]}';

/**
 * The investigator's prompt: the instructions and the reply shape first, then the evidence and the open incidents fenced as untrusted text.
 * @param evidence The evidence and the open incidents.
 * @returns The prompt.
 */
export function windowPrompt(evidence: Evidence): string {
  const { source, since, until } = evidence.input;
  const lines = evidenceLines(evidence);
  const open = evidence.open.map((incident) => `${incident.fingerprint}: ${incident.title}`);
  const gaps = evidence.gaps.length === 0 ? ['none'] : evidence.gaps;
  return [
    `Investigate the log lines of ${source} from ${since} to ${until}. You read only; you change nothing.`,
    'Give one finding per root cause. Cite its evidence by the references below, never one that is not listed, and give it the fingerprint of one line it cites. A finding whose fingerprint is an open incident is that incident seen again: keep its fingerprint.',
    `Reply with one JSON object: ${replyShape}.`,
    fence(
      untrusted(
        [
          ...lines,
          '',
          'Open incidents:',
          ...(open.length === 0 ? ['none'] : open),
          '',
          'Gaps in the read:',
          ...gaps,
        ].join('\n'),
      ),
      'the log lines and open incidents',
      { maxBytes: promptBytes },
    ),
  ].join('\n\n');
}

/**
 * Builds the stop for a reply that cites what the evidence does not hold.
 * @param where The path in the reply.
 * @param reason What is wrong.
 * @returns The stop.
 */
function refused(where: string, reason: string): Stop {
  return stop(problem(errors, 'error_flow_answer_invalid', { step: 'investigate', where, reason }));
}

/**
 * Checks every finding against the evidence: each reference must be listed, and the fingerprint must be one of the cited lines'.
 * @param report The parsed report.
 * @param known The evidence lines by reference.
 * @returns Nothing, or a stop naming the first finding that breaks a rule.
 */
function cited(
  report: WindowReport,
  known: ReadonlyMap<string, EvidenceLine>,
): Result<undefined, Stop> {
  for (const [index, finding] of report.findings.entries()) {
    const unknown = finding.evidence.find((ref) => !known.has(ref));
    if (unknown !== undefined)
      return err(refused(`findings.${index}.evidence`, `${unknown} is not in the evidence`));
    const prints = finding.evidence.map((ref) => known.get(ref)?.fingerprint);
    if (!prints.includes(finding.fingerprint))
      return err(
        refused(`findings.${index}.fingerprint`, 'it is not the fingerprint of a cited line'),
      );
  }
  return ok(undefined);
}

/**
 * Folds one reported finding into the findings kept so far, by fingerprint: evidence merged, the worst severity, and the count taken from the logs.
 * @param folded The findings so far, by fingerprint; updated.
 * @param finding The reported finding.
 * @param evidence The evidence lines by reference, and the open incidents.
 */
function fold(
  folded: Map<string, WindowFinding>,
  finding: WindowReport['findings'][number],
  evidence: {
    readonly known: ReadonlyMap<string, EvidenceLine>;
    readonly open: readonly OpenIncident[];
  },
): void {
  const held = folded.get(finding.fingerprint);
  const refs = new Set([...(held?.evidence ?? []).map((line) => line.ref), ...finding.evidence]);
  const lines = [...refs].flatMap((ref) => evidence.known.get(ref) ?? []);
  const incident = evidence.open.find((entry) => entry.fingerprint === finding.fingerprint);
  folded.set(finding.fingerprint, {
    fingerprint: finding.fingerprint,
    status: incident === undefined ? 'new' : 'seen_again',
    incident: incident?.target ?? null,
    title: held?.title ?? finding.title,
    description: held?.description ?? finding.description,
    service: held?.service ?? finding.service,
    severity: held?.severity === 'error' || finding.severity === 'error' ? 'error' : 'warning',
    seen: lines.reduce((total, line) => total + line.seen, 0),
    evidence: lines.map(({ ref, first, last, sample }) => ({ ref, first, last, sample })),
  });
}

/**
 * Reads the investigator's reply: every reference must be in the evidence and every fingerprint one of its cited lines'; findings sharing a fingerprint fold into one, and a fingerprint of an open incident is that incident seen again, never a new finding.
 * @param evidence The evidence the agent read.
 * @param reply The agent's reply.
 * @returns The summary, findings within the day's cap and gaps, the jump back to the investigator for a first reply that breaks its shape, or a stop for a second one or for a citation outside the evidence.
 */
export function investigated(
  evidence: Evidence,
  reply: Reply,
): Result<Investigated | Jump<'investigate', Evidence>, Stop> {
  const read = reread('investigate', reply, WindowReport, evidence);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: report, state } = read.value;
  const known = new Map(state.lines.map((line) => [line.ref, line]));
  const checked = cited(report, known);
  if (!checked.ok) return checked;
  const folded = new Map<string, WindowFinding>();
  for (const finding of report.findings) fold(folded, finding, { known, open: state.open });
  const found = {
    input: state.input,
    summary: report.summary,
    findings: [...folded.values()],
    gaps: [...new Set([...state.gaps, ...report.gaps])],
  };
  return ok(capped(found, state));
}
