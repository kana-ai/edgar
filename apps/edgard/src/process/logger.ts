import { redactor } from '@edgar/runtime';

/** How serious a log line is. */
type Level = 'info' | 'warn' | 'error' | 'fatal';

/** Writes one JSON line per event. */
export interface Logger {
  readonly log: (level: Level, message: string, fields?: Readonly<Record<string, unknown>>) => void;
}

/** The process's logger, which can also be told the exact values it must never write. */
export interface ProcessLogger extends Logger {
  readonly hide: (secrets: readonly string[]) => void;
}

/**
 * Creates a logger that writes JSON lines; callers pass codes and names, never secret values, and a value of a known key shape, a bearer value, a URL's password or a value `hide` was given, passed by mistake, is still written as `[redacted]`.
 * @param write Where a line goes.
 * @returns The logger.
 */
export function createLogger(
  write: (line: string) => void = (line) => {
    console.log(line);
  },
): ProcessLogger {
  let redact = redactor([]);
  return {
    hide: (secrets) => {
      redact = redactor(secrets);
    },
    log: (level, message, fields = {}) => {
      write(
        JSON.stringify(
          { time: new Date().toISOString(), level, message, ...fields },
          (_key, value: unknown) => (typeof value === 'string' ? redact(value) : value),
        ),
      );
    },
  };
}

/**
 * Hands out a logger's warning line as a plain function, for a package that only warns.
 * @param logger The logger.
 * @returns A function that writes one warning line.
 */
export function warningsOf(
  logger: Logger,
): (message: string, fields: Readonly<Record<string, string>>) => void {
  return (message, fields) => {
    logger.log('warn', message, fields);
  };
}
