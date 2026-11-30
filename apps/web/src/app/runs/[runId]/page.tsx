import { RunView } from '#web/components/screens/run';
import { Refused } from '#web/components/shell/states';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import type { RunTab } from '@edgar/ui/screens';
import { firstOf } from '#web/library/rules/address';
import { refusalStateOf, sentenceOf } from '#web/library/rules/outcome';
import {
  loadDiff,
  loadRun,
  loadTurns,
  type FileLines,
  type TurnsPage,
} from '#web/library/services/run';
import { shellOf } from '#web/library/services/shell';

/** The run page's tabs an address may open with `?tab=`, as the Runs footer's Logs link does. */
const runTabs = [
  'timeline',
  'changes',
  'checks',
  'screenshots',
  'transcript',
] as const satisfies readonly RunTab[];

/**
 * Reads the next page of a run's transcript, for its Load more.
 * @param runId The run.
 * @param cursor The cursor the page before sent.
 * @returns The turns and the next cursor, or the refusal's sentence.
 */
async function turnsAfter(runId: string, cursor: string): Promise<TurnsPage> {
  'use server';
  return loadTurns(await requestClient(), runId, cursor, zoneOf(process.env));
}

/**
 * Reads the lines of a changed file opened past the ones the page fetched.
 * @param runId The run.
 * @param path The file's path.
 * @returns The lines, or the refusal's sentence.
 */
async function linesOf(runId: string, path: string): Promise<FileLines> {
  'use server';
  return loadDiff(await requestClient(), runId, path);
}

/**
 * One run: its stages on one time axis, its changes, checks and transcript, and the approval it waits on; `?panel=history` shows the ticket's other runs, and `?step=` the model requests of the step open in the panel.
 * @param props The run id and the address's query.
 * @returns The Run page.
 */
export default async function Page(props: {
  readonly params: Promise<{ readonly runId: string }>;
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) {
  const [client, params, query] = await Promise.all([
    requestClient(),
    props.params,
    props.searchParams,
  ]);
  const history = firstOf(query['panel']) === 'history';
  const step = firstOf(query['step']);
  const tab = runTabs.find((name) => name === firstOf(query['tab']));
  const [shell, run] = await Promise.all([
    shellOf(client),
    loadRun(client, params.runId, history, step, new Date(), zoneOf(process.env)),
  ]);
  if (!shell.ok) {
    return (
      <Refused
        current="runs"
        title="Runs"
        state={refusalStateOf(shell.error)}
        sentence={sentenceOf(shell.error)}
      />
    );
  }
  if (run.kind === 'refused') {
    return (
      <Refused
        current="runs"
        title="This run"
        back={{ label: 'Open Runs', href: '/runs' }}
        waitingCount={shell.value.waitingCount}
        accountName={shell.value.accountName}
        state={refusalStateOf(run.refusal)}
        sentence={sentenceOf(run.refusal)}
      />
    );
  }
  return (
    <RunView
      {...run}
      runId={params.runId}
      waitingCount={shell.value.waitingCount}
      viewer={shell.value.viewer}
      initialTab={tab}
      turnsAfter={turnsAfter}
      linesOf={linesOf}
    />
  );
}
