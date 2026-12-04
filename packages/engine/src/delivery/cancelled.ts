import { memberId, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';

/** Why a cancelled run ended, as its starter and its card are told. */
export interface Cancelled {
  /** The member who cancelled it; none when a step, a feeder or the engine did. */
  readonly by: string | undefined;
  /** What the person who started the run hears. */
  readonly told: string;
  /** What the run's card hears: why a step declined, or which person cancelled it; none when the card itself was closed or taken. */
  readonly card: string | undefined;
  /** True when the canceller asked that no one be told: no card comment, thread update or message to whoever started the run. */
  readonly quiet: boolean;
}

/** The part of a run's stored failure that says why a step ended it. */
const StoredFailure = z.object({ message: z.string().trim().min(1) });

/** The part of a cancel's journal entry that says why, as the person or the feeder gave it. */
const CancelData = z.object({
  reason: z.string().trim().min(1).optional(),
  quiet: z.literal(true).optional(),
});

/** What a cancel by someone who is not a known member is named. */
const someone = 'Someone';

/**
 * Ends a reason with a full stop when it has none.
 * @param text The reason.
 * @returns The sentence.
 */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Reads who asked for a run's cancel, why, and whether quietly: the newest cancel a member or a feeder made, never the worker that stopped a running run once asked.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns The canceller's kind, id, reason and quiet mark, or undefined when neither cancelled it.
 */
async function askedBy(
  open: DatabaseTransaction,
  run: RunId,
): Promise<
  | {
      readonly kind: string;
      readonly id: string;
      readonly reason: string | undefined;
      readonly quiet: boolean;
    }
  | undefined
> {
  const row = await open
    .selectFrom('step_events')
    .select(['actor_kind', 'actor_id', 'data'])
    .where('run_id', '=', run)
    .where('type', 'in', ['run_cancel_requested', 'run_cancelled'])
    .where('actor_kind', 'in', ['member', 'feeder'])
    .orderBy('n', 'desc')
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const data = CancelData.safeParse(row.data);
  return {
    kind: row.actor_kind,
    id: row.actor_id,
    reason: data.success ? data.data.reason : undefined,
    quiet: data.success && data.data.quiet === true,
  };
}

/**
 * Names a member as people read it; the local principal, or a member since removed, is someone.
 * @param open The caller's transaction.
 * @param id The member's id.
 * @returns The display name.
 */
async function nameOf(open: DatabaseTransaction, id: string): Promise<string> {
  const member = memberId.safeParse(id);
  if (!member.success) return someone;
  const row = await open
    .selectFrom('members')
    .select('display_name')
    .where('id', '=', member.data)
    .executeTakeFirst();
  const name = row?.display_name.trim() ?? '';
  return name === '' ? someone : name;
}

/**
 * Says why a run was cancelled: a step that declined it gives its reason, a member is named with the reason they gave, and a feeder gives its own reason, such as the card being closed where it came from.
 * @param open The transaction that cancels the run.
 * @param run The run.
 * @returns Who cancelled it, what its starter and its card are told, and whether quietly.
 */
export async function cancelledOf(open: DatabaseTransaction, run: RunId): Promise<Cancelled> {
  const row = await open
    .selectFrom('runs')
    .select('failure')
    .where('id', '=', run)
    .executeTakeFirst();
  const failure = StoredFailure.safeParse(row?.failure);
  if (failure.success) {
    const why = sentence(failure.data.message);
    return {
      by: undefined,
      told: `It was cancelled. ${why}`,
      card: `I stopped. ${why}`,
      quiet: false,
    };
  }
  const asked = await askedBy(open, run);
  if (asked === undefined)
    return { by: undefined, told: 'It was cancelled.', card: undefined, quiet: false };
  const said = asked.reason === undefined ? '' : ` ${sentence(asked.reason)}`;
  if (asked.kind !== 'member')
    return { by: undefined, told: `It was cancelled.${said}`, card: undefined, quiet: asked.quiet };
  const name = await nameOf(open, asked.id);
  const quoted = asked.reason === undefined ? '' : ` They said: "${asked.reason.trim()}"`;
  return {
    by: asked.id,
    told: `${name} cancelled it.${quoted}`,
    card: `I stopped: ${name} cancelled this run.${quoted}`,
    quiet: asked.quiet,
  };
}
