import { runId, type Environment } from '@edgar/core';
import { read, type JsonValue } from '@edgar/database';
import { openWorkspaceDatabase } from './database';
import { exitCodes, printProblems, type Output } from './terminal';

/** One journal line as `edgar events` prints it. */
export interface EventLine {
  readonly n: number;
  readonly at: Date;
  readonly type: string;
  readonly actor_kind: string;
  readonly actor_id: string;
  readonly data: JsonValue;
}

/**
 * Formats a run's journal, one event per line.
 * @param events The events in order.
 * @returns The lines.
 */
export function formatEvents(events: readonly EventLine[]): string {
  return events
    .map(
      (event) =>
        `${String(event.n).padStart(3)}  ${event.at.toISOString()}  ${event.type.padEnd(20)}  ${event.actor_kind}:${event.actor_id}  ${JSON.stringify(event.data)}`,
    )
    .join('\n');
}

/**
 * Prints a run's events in order.
 * @param options The workspace folder and the run id as typed.
 * @param environment The process's variables.
 * @param output Where to write.
 * @returns The exit code.
 */
export async function events(
  options: { readonly folder: string; readonly run: string },
  environment: Environment,
  output: Output,
): Promise<number> {
  const id = runId.safeParse(options.run);
  if (!id.success) {
    output.fail(`"${options.run}" is not a run id.`);
    return exitCodes.usage;
  }
  const database = await openWorkspaceDatabase(options.folder, environment);
  if (!database.ok) {
    printProblems(database.error, output);
    return exitCodes.failed;
  }
  const run = id.data;
  const rows = await read(database.value, (open) =>
    open
      .selectFrom('step_events')
      .select(['n', 'at', 'type', 'actor_kind', 'actor_id', 'data'])
      .where('run_id', '=', run)
      .orderBy('n')
      .execute(),
  );
  await database.value.destroy();
  if (!rows.ok) {
    printProblems([rows.error], output);
    return exitCodes.failed;
  }
  output.print(rows.value.length === 0 ? `No events for run ${run}.` : formatEvents(rows.value));
  return rows.value.length === 0 ? exitCodes.failed : exitCodes.ok;
}
