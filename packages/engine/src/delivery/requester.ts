import { sql } from 'kysely';
import type { Notice, NoticeCard, RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import { report } from './report';
import { stopKey, thisTurn } from './turn';

/** The part of a run's input that names its card by its short key and its link. */
const RunKey = z.object({
  item: z.object({ key: z.string().optional(), url: z.string().optional() }),
});

/** What the person who started a run hears when it ends having done its work; `unfinished` is a run that succeeded with its work left undone, told as the result of their request. A run that failed or was cancelled tells them nothing: the reporting table tells a stopped run on its card only, and a cancelled one nowhere. */
const endedText = {
  succeeded: { outcome: 'finished', text: 'It finished. Its page shows what it did.' },
  unfinished: {
    outcome: 'stopped',
    text: 'It stopped before its work was done. Its page says why.',
  },
} as const satisfies Record<
  'succeeded' | 'unfinished',
  {
    readonly outcome: Extract<Notice, { readonly kind: 'ended' }>['outcome'];
    readonly text: string;
  }
>;

/**
 * Tells whether a run already queued a review done in its current turn, the reply that tells its person the change they asked for is made, so its plain finish would only repeat it; one from before a person sent the run back does not count.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns Whether it did.
 */
async function toldDone(open: DatabaseTransaction, run: RunId): Promise<boolean> {
  const row = await open
    .selectFrom('outbox')
    .select('id')
    .where('run_id', '=', run)
    .where(sql<boolean>`payload->>'kind' = 'review_done'`)
    .where(thisTurn(run))
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Names a run's card as its notices do, by the key and link its input gives and its title, with the person who asked for the run.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns The card and who asked, null for nobody, or undefined when the run is gone.
 */
export async function runCardOf(
  open: DatabaseTransaction,
  run: RunId,
): Promise<{ readonly card: NoticeCard; readonly asker: string | null } | undefined> {
  const row = await open
    .selectFrom('runs')
    .select(['title', 'input', 'requested_by'])
    .where('id', '=', run)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const key = RunKey.safeParse(row.input);
  const card = {
    id: key.success ? key.data.item.key : undefined,
    url: key.success ? key.data.item.url : undefined,
    title: row.title.trim(),
    source: undefined,
  };
  return { card, asker: row.requested_by };
}

/**
 * Tells the person who started a run, once and once more after each time it was sent back, that it finished or left its work unfinished, as the result of their request, on the one channel their choices allow, except a finish a review done already told them, naming its card by its key and title, and why when the caller knows; a run nobody started tells nobody.
 * @param open The transaction that ends the run, or that of the step that left its work unfinished.
 * @param run The run.
 * @param to How it ended.
 * @param why What they hear in place of the plain ending, such as why its work was left undone.
 * @returns Once the notice is queued or skipped.
 */
export async function tellRequesterEnded(
  open: DatabaseTransaction,
  run: RunId,
  to: keyof typeof endedText,
  why?: { readonly text: string },
): Promise<void> {
  const named = await runCardOf(open, run);
  if (named === undefined || named.asker === null) return;
  const { card } = named;
  if (to === 'succeeded' && (await toldDone(open, run))) return;
  const { outcome, text } = endedText[to];
  await report(open, {
    runId: run,
    event: 'run_finished',
    notice: { kind: 'ended', outcome, card, text: why?.text ?? text, link: 'Open run' },
    dedupeKey: await stopKey(open, run, 'requester-ended'),
  });
}
