import { fromThrowing, type Severity } from '@edgar/core';
import { z } from 'zod';

const names: ReadonlyMap<string, Severity> = new Map(
  Object.entries({
    trace: 'debug',
    debug: 'debug',
    info: 'info',
    notice: 'info',
    warn: 'warning',
    warning: 'warning',
    error: 'error',
    err: 'error',
    fatal: 'critical',
    critical: 'critical',
    crit: 'critical',
    panic: 'critical',
    alert: 'critical',
    emerg: 'critical',
    emergency: 'critical',
  } as const satisfies Record<string, Severity>),
);

const Fields = z.object({
  level: z.union([z.string().max(20), z.number()]).optional(),
  severity: z.string().max(20).optional(),
  lvl: z.string().max(20).optional(),
});

const logfmt = /\b(level|lvl|severity)=["']?([A-Za-z]+)/i;

const keywords: readonly (readonly [RegExp, Severity])[] = [
  [/\b(FATAL|PANIC|CRITICAL)\b|^panic: |\[(crit|alert|emerg)\]/, 'critical'],
  [/\bERROR\b|^Traceback \(most recent call last\)|\w(Error|Exception):|\[error\]/, 'error'],
  [/\bWARN(ING)?\b|\[warn\]/, 'warning'],
  [/\bDEBUG\b|\[debug\]/, 'debug'],
  [/\bINFO\b|\[(info|notice)\]/, 'info'],
];

/**
 * Maps a level name, or a numeric pino level, to a severity.
 * @param level The level as the line wrote it.
 * @returns The severity, or undefined when the name is unknown.
 */
function named(level: string | number | undefined): Severity | undefined {
  if (typeof level === 'string') return names.get(level.toLowerCase());
  if (level === undefined) return undefined;
  if (level >= 60) return 'critical';
  if (level >= 50) return 'error';
  if (level >= 40) return 'warning';
  return level >= 30 ? 'info' : 'debug';
}

/**
 * Reads the level a JSON log line names in its level, severity or lvl field.
 * @param text The line.
 * @returns The severity, or undefined when the line is not JSON or names none.
 */
function jsonLevel(text: string): Severity | undefined {
  if (!text.startsWith('{')) return undefined;
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  const fields = Fields.safeParse(json.ok ? json.value : undefined);
  if (!fields.success) return undefined;
  return named(fields.data.level) ?? named(fields.data.severity) ?? named(fields.data.lvl);
}

/**
 * Decides how serious a container's log line is: a JSON level field, then a logfmt level, then words such as ERROR, panic or Traceback, else stderr as a warning and stdout as info.
 * @param text The line, without its timestamp.
 * @param stream The stream it went to.
 * @returns The severity.
 */
export function levelOf(text: string, stream: 'stdout' | 'stderr'): Severity {
  const found = jsonLevel(text) ?? named(logfmt.exec(text)?.[2]);
  if (found !== undefined) return found;
  const keyword = keywords.find(([pattern]) => pattern.test(text));
  return keyword?.[1] ?? (stream === 'stderr' ? 'warning' : 'info');
}
