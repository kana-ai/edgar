/** How serious a log line is. */
type Level = 'info' | 'warn' | 'error' | 'fatal';

/** Writes one JSON line per event. */
export interface Logger {
  readonly log: (level: Level, message: string, fields?: Readonly<Record<string, unknown>>) => void;
}

/**
 * Creates a logger that writes JSON lines; callers pass codes and names, never secret values.
 * @param write Where a line goes.
 * @returns The logger.
 */
export function createLogger(
  write: (line: string) => void = (line) => {
    console.log(line);
  },
): Logger {
  return {
    log: (level, message, fields = {}) => {
      write(JSON.stringify({ time: new Date().toISOString(), level, message, ...fields }));
    },
  };
}
