import { describeThrown } from '@edgar/core';
import type { Logger } from './logger';

/**
 * Logs an uncaught exception or unhandled rejection as fatal, then exits so the supervisor restarts the process.
 * @param logger Where the fatal line goes.
 * @returns The same fatal handler, for failures a library catches before they reach the process, such as a request handler that threw.
 */
export function exitOnFatal(logger: Logger): (thrown: unknown) => void {
  const fatal = (thrown: unknown): void => {
    logger.log('fatal', 'uncaught failure', { reason: describeThrown(thrown) });
    process.exit(1);
  };
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
  return fatal;
}

/** How long a stop may take before the process exits anyway; a stop aborts every held step and gives a delivery send in flight a short grace, so it ends well inside this, and the unit's stop timeout must be longer. */
const hardStopMilliseconds = 20_000;

/**
 * Stops the process's parts on SIGTERM or SIGINT: open requests finish, held steps stop and their runs go back to the queue, and the process exits 0; a stop that outlasts the bound is logged and the process exits 1.
 * @param stop Stops the server and the engine.
 * @param logger Where the stop is logged.
 * @returns Nothing.
 */
export function stopOnSignals(stop: () => Promise<void>, logger: Logger): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      logger.log('info', 'stopping', { signal });
      const timer = setTimeout(() => {
        logger.log('fatal', 'stop timed out', { milliseconds: hardStopMilliseconds });
        process.exit(1);
      }, hardStopMilliseconds);
      timer.unref();
      stop().then(
        () => {
          clearTimeout(timer);
          process.exitCode = 0;
        },
        (thrown: unknown) => {
          clearTimeout(timer);
          logger.log('error', 'stop failed', { reason: describeThrown(thrown) });
          process.exitCode = 1;
        },
      );
    });
  }
}
