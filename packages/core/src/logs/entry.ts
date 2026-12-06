import { z } from 'zod';
import type { ProviderError } from '../errors/provider';
import { branded, type Brand } from '../ids/brand';
import type { Result } from '../result/value';
import type { UntrustedText } from '../sources/fence';

/** How serious a log line is, from least to most. */
export const severities = ['debug', 'info', 'warning', 'error', 'critical'] as const;

/** How serious a log line is. */
export type Severity = (typeof severities)[number];

/** Parses a severity, for an extension's options. */
export const severity = z.enum(severities);

/**
 * Tells whether a severity reaches a floor.
 * @param found The severity of a line.
 * @param floor The lowest severity wanted.
 * @returns True when the line is at least as serious as the floor.
 */
export function atLeast(found: Severity, floor: Severity): boolean {
  return severities.indexOf(found) >= severities.indexOf(floor);
}

/** The most bytes one read of a log source may take. */
export const readBytes = 8 * 1024 * 1024;

/** The most bytes one sweep of a log source may take over all its reads. */
export const sweepBytes = 48 * 1024 * 1024;

/** Where a log source resumes; opaque, written and read only by the source that made it. */
export type LogCursor = Brand<string, 'LogCursor'>;

/** Parses a log cursor. */
export const logCursor = branded(z.string().min(1).max(1024), 'LogCursor');

/** One log line: where it came from, when, how serious, and its text, which is always untrusted; `environment` names where it ran and `commit` the commit id of the build that wrote it, full or at least 7 hex digits, each only when the source's entry says so. */
export interface LogEntry {
  readonly source: string;
  readonly service: string;
  readonly timestamp: string;
  readonly severity: Severity;
  readonly text: UntrustedText;
  readonly labels: Readonly<Record<string, string>>;
  readonly environment?: string;
  readonly commit?: string;
}

/** Why a read skipped some log bytes for good: a byte budget, a line limit, more places than a read covers, a place that went away, or bytes that did not parse. */
export type GapReason = 'byte_limit' | 'line_limit' | 'source_limit' | 'gone' | 'unreadable';

/** Log bytes a read skipped for good, so a reader never mistakes a cut read for a whole one. */
export interface Gap {
  readonly where: string;
  readonly reason: GapReason;
}

/** One read of a log source: the lines, where to resume, what was skipped, the bytes it took, and whether it is caught up. */
export interface LogPage {
  readonly entries: readonly LogEntry[];
  readonly cursor: LogCursor | null;
  readonly gaps: readonly Gap[];
  readonly bytes: number;
  readonly complete: boolean;
}

/** What to read: a time range or a cursor, a source-specific filter, a severity floor, and the bounds. */
export interface LogQuery {
  readonly since?: string | undefined;
  readonly until?: string | undefined;
  readonly filter?: string | undefined;
  readonly minSeverity?: Severity | undefined;
  readonly cursor?: LogCursor | null | undefined;
  readonly limit: number;
  readonly maxBytes: number;
  readonly signal: AbortSignal;
}

/** How the findings of a source are filed on a tracker when the source says: the most new cards a day, the team the cards go to, the person they are assigned to, and one label they wear beside the incident label. */
export interface Filing {
  readonly dailyCap: number;
  readonly team?: string | undefined;
  readonly assignee?: string | undefined;
  readonly label?: string | undefined;
}

/** Reads log lines from one place, such as the containers of a host or a cloud project, and may say how its findings are filed. */
export interface LogSource {
  readonly read: (query: LogQuery) => Promise<Result<LogPage, ProviderError>>;
  readonly filing?: Filing | undefined;
}
