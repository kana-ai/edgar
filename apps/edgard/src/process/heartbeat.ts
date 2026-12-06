import { ok } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import type { Engine } from '@edgar/engine';
import type { Logger } from './logger';
import type { EngineContext } from './context';

/** How often a worker logs its heartbeat and, while every pass is healthy, stamps its row in `workers`. */
const heartbeatMilliseconds = 30_000;

/**
 * Logs one heartbeat, and stamps the worker's row while every pass is healthy, so `workers.heartbeat_at` shows which workers are alive and well.
 * @param database The worker's database.
 * @param engine The running engine.
 * @param logger Where the heartbeat is logged.
 * @returns Whether the row was stamped.
 */
export async function beat(
  database: Database,
  engine: Pick<Engine, 'workerId' | 'lagging'>,
  logger: Logger,
): Promise<boolean> {
  const lagging = engine.lagging();
  logger.log('info', 'heartbeat', { worker: engine.workerId, lagging });
  if (lagging.length > 0) return false;
  const stamped = await transaction(database, async (open) =>
    ok(
      await open
        .updateTable('workers')
        .set({ heartbeat_at: new Date() })
        .where('id', '=', engine.workerId)
        .execute(),
    ),
  );
  if (!stamped.ok)
    logger.log('warn', 'heartbeat not stamped', {
      worker: engine.workerId,
      code: stamped.error.code,
    });
  return stamped.ok;
}

/**
 * Beats every heartbeat interval until cleared, and pings the watchdog after each stamped beat, so systemd restarts a worker that is stuck or cannot reach its database; a bug in a beat goes to fatal.
 * @param database The worker's database.
 * @param engine The running engine.
 * @param context The logger, the watchdog, and where a bug goes.
 * @returns The interval, which the stop clears.
 */
export function startHeartbeat(
  database: Database,
  engine: Pick<Engine, 'workerId' | 'lagging'>,
  context: Pick<EngineContext, 'logger' | 'fatal' | 'watchdog'>,
): ReturnType<typeof setInterval> {
  return setInterval(() => {
    beat(database, engine, context.logger)
      .then(async (stamped) => (stamped ? context.watchdog?.() : undefined))
      .then(undefined, context.fatal);
  }, heartbeatMilliseconds);
}
