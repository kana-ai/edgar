import { ok, type HealthState } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { enqueueHealth, type Engine } from '@edgar/engine';
import type { Logger } from './logger';
import type { EngineContext } from './context';

/** How long the started and stopped notices of one deploy share a key: every worker of a rolling deploy starts inside it, and a later restart of the same release gets a pair of its own. */
const healthWindowMilliseconds = 15 * 60_000;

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

/**
 * Queues one notice about a worker of this release starting or stopping; the release and the time window in its dedupe key keep it once however many workers of one deploy do the same, while a later restart of the same release tells people again, and a failure is only logged, since the worker goes on either way. shortcut: a deploy that crosses a window's edge sends its notice twice; key it on a deploy id when deploys carry one.
 * @param database The worker's database.
 * @param health The state, the release and the plain sentences people read.
 * @param context Where a failure is logged, and the clock.
 * @returns Once queued or logged.
 */
export async function announce(
  database: Database,
  health: {
    readonly state: HealthState;
    readonly release: string;
    readonly summary: string;
  },
  context: Pick<EngineContext, 'logger' | 'now'>,
): Promise<void> {
  const { state, release, summary } = health;
  const time = (context.now?.() ?? new Date()).getTime();
  const window = Math.floor(time / healthWindowMilliseconds) * healthWindowMilliseconds;
  const dedupeKey = `health:${state}:${release}:${new Date(window).toISOString().slice(0, 16)}`;
  const queued = await transaction(database, async (open) =>
    ok(await enqueueHealth(open, { runId: null, dedupeKey, event: 'other', state, summary })),
  );
  if (!queued.ok)
    context.logger.log('warn', 'health notice not queued', { state, code: queued.error.code });
}

/**
 * Says that a worker is stopping on purpose.
 * @param release The release.
 * @returns The sentence of the stopped notice.
 */
export function stopText(release: string): string {
  return `A worker of EDGAR ${release} is stopping, as it does for a deploy or a restart.`;
}

/**
 * Says how many worker processes a release runs on.
 * @param release The release.
 * @param processes The worker processes of the deployment.
 * @returns The sentences of the started notice.
 */
export function startedText(release: string, processes: number): string {
  const counted = processes === 1 ? '1 worker process' : `${processes} worker processes`;
  return `EDGAR ${release} started. This deployment runs ${counted}.`;
}
