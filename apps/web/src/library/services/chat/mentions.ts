import type { OutputOf } from '@edgar/contracts';
import type { Mention } from '@edgar/ui/screens';

type Run = Pick<
  OutputOf<'runsList'>['runs'][number],
  'runId' | 'ticket' | 'ticketKey' | 'title' | 'state' | 'project'
>;

/** The # menu's runs, and the run behind each name it offers. */
export type MentionsShown = {
  readonly items: readonly Mention[];
  readonly runIds: Readonly<Record<string, string>>;
};
/**
 * Names runs the way the kit's rows and # menu show them: the card's short key when the run kept one, else the ticket, without its owner (`acme/api#7` is `api#7`), or the start of the id when there is none or another run on the list holds it.
 * @param runs The runs, in list order.
 * @returns The name of each run, by run id.
 */
export function namesOf(
  runs: readonly Pick<Run, 'runId' | 'ticket' | 'ticketKey'>[],
): ReadonlyMap<string, string> {
  const taken = new Set<string>();
  return new Map(
    runs.map((run) => {
      const label = run.ticketKey ?? run.ticket;
      const ticket = label.slice(label.lastIndexOf('/') + 1);
      const name = ticket === '' || taken.has(ticket) ? run.runId.slice(0, 8) : ticket;
      taken.add(name);
      return [run.runId, name];
    }),
  );
}

/**
 * Offers recent runs in the # menu, each named as the thread list names it.
 * @param runs The runs, newest first.
 * @returns The menu's runs and the run behind each name.
 */
export function mentionsOf(runs: readonly Run[]): MentionsShown {
  const names = namesOf(runs);
  const runIds: Record<string, string> = {};
  const items = runs.flatMap((run): Mention[] => {
    const name = names.get(run.runId);
    if (name === undefined) return [];
    runIds[name] = run.runId;
    return [{ group: 'Runs', id: name, state: run.state, title: run.title, meta: run.project }];
  });
  return { items, runIds };
}

/**
 * Reads the one run a message mentions with #, so the question goes to that run's thread.
 * @param text The message.
 * @param runIds The run behind each name the # menu offers.
 * @returns The run, or undefined when the message mentions none or several.
 */
export function aboutOf(
  text: string,
  runIds: Readonly<Record<string, string>>,
): string | undefined {
  const named = new Set(
    [...text.matchAll(/(?:^|\s)#([\w-]+(?:#\d+)?)/g)].flatMap((match) => {
      const id = match[1] === undefined ? undefined : runIds[match[1]];
      return id === undefined ? [] : [id];
    }),
  );
  return named.size === 1 ? [...named][0] : undefined;
}
