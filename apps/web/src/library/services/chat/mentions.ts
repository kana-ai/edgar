import type { OutputOf } from '@edgar/contracts';
import type { Mention } from '@edgar/ui/screens';
import { noteOf, runNameOf, type RunNaming } from '#web/library/rules/runs';

type Run = Pick<
  OutputOf<'runsList'>['runs'][number],
  | 'runId'
  | 'ticket'
  | 'ticketKey'
  | 'source'
  | 'sourceName'
  | 'revision'
  | 'title'
  | 'state'
  | 'project'
>;

/** The # menu's runs, and the run behind each name it offers. */
export type MentionsShown = {
  readonly items: readonly Mention[];
  readonly runIds: Readonly<Record<string, string>>;
};
/**
 * Writes a name as one # token: words joined by hyphens, with a GitHub issue's number kept last, as `web-revision-2#13`.
 * @param name The run's name.
 * @param suffix What tells it apart, or empty.
 * @returns The token.
 */
function tokenOf(name: string, suffix: string): string {
  const at = name.indexOf('#');
  const head = at === -1 ? name : name.slice(0, at);
  const number = at === -1 ? '' : name.slice(at);
  return `${[head, suffix].filter((part) => part !== '').join(' ')}${number}`.replaceAll(
    /\s+/g,
    '-',
  );
}

/**
 * Picks a run's first name no run before it holds: its name, then with its revision or "retry", then with a count.
 * @param run The run.
 * @param taken The names the runs before it hold.
 * @returns The name.
 */
function freeNameOf(run: RunNaming, taken: ReadonlySet<string>): string {
  const name = runNameOf(run);
  const note = noteOf(run) ?? '';
  const tried = [tokenOf(name, ''), tokenOf(name, note)].find((token) => !taken.has(token));
  if (tried !== undefined) return tried;
  let count = 2;
  while (taken.has(tokenOf(name, `${note} ${count}`))) count += 1;
  return tokenOf(name, `${note} ${count}`);
}

/**
 * Names runs the way the kit's rows and # menu show them: the card's short key or the GitHub issue without its owner (`acme/api#7` is `api#7`), else what started the run, never a piece of its id; a run whose name another run on the list holds adds its revision, else a count.
 * @param runs The runs, in list order.
 * @returns The name of each run, by run id.
 */
export function namesOf(
  runs: readonly (RunNaming & Pick<Run, 'runId'>)[],
): ReadonlyMap<string, string> {
  const taken = new Set<string>();
  return new Map(
    runs.map((run) => {
      const name = freeNameOf(run, taken);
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
