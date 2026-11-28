import { err, ok, problem, type CallFailure, type Result } from '@edgar/core';
import type { Database } from '@edgar/database';
import type { OutboxMessage } from '../delivery/outbox';
import type { OwedTarget, OwedWrite } from '../delivery/owed';
import { errors } from '../error';
import type { Workflow } from '../steps/define';
import { demoSubscriber, demoWorkflow } from './demo';

const unroutable: CallFailure = { kind: 'not_found', retry: 'permanent', progress: 'not_sent' };

/**
 * The workflows every release loads.
 * @param database The typed database their steps use.
 * @returns The built-in workflows.
 */
export function builtInWorkflows(database: Database): readonly Workflow[] {
  return [demoWorkflow(database)];
}

/**
 * Delivers an outbox message to a built-in subscriber; shortcut: only the demo marker has one, extensions register theirs later.
 * @param message The claimed message.
 * @returns Nothing once delivered, or a permanent failure for a subscriber nobody serves.
 */
export async function builtInDelivery(message: OutboxMessage): Promise<Result<void, CallFailure>> {
  return message.subscriber === demoSubscriber ? ok(undefined) : err(unroutable);
}

/**
 * The failure of an owed write no mounted tracker serves, naming its mount and slot.
 * @param write The owed write.
 * @returns A permanent, unsent failure with its code and message.
 */
export function unroutableWrite(write: Pick<OwedWrite, 'extension' | 'slot'>): CallFailure {
  const found = problem(errors, 'error_owed_unroutable', {
    mount: write.extension,
    slot: write.slot,
  });
  return { ...found, retry: 'permanent', progress: 'not_sent' };
}

/** The owed-write target for a mount no extension serves: every write fails as unroutable, with its mount named. */
export const builtInOwedTarget: OwedTarget = {
  find: async (write) => err(unroutableWrite(write)),
  write: async (write) => err(unroutableWrite(write)),
};
