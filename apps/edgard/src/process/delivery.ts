import type { CallFailure, Feeder, Notifier, Result, RunId, SilenceReason } from '@edgar/core';
import type { Database } from '@edgar/database';
import {
  builtInDelivery,
  deliverNotice,
  deliverPersonal,
  deliverSilence,
  extraNotifierSubscriber,
  keepDecision,
  notifierSubscriber,
  personOf,
  silenceSubscriber,
  type OutboxMessage,
  type OutboxSent,
} from '@edgar/engine';
import { runPage } from '../configuration';
import type { Sources } from './feeds';
import { askSubscriber, deliverAsk, type AskDelivery } from './asks';

/** The start of the subscriber of every notifier mount after the first. */
const extraNotifiers = extraNotifierSubscriber('');

/**
 * Routes a claimed outbox message: a notice to the first notifier mount that chats, whatever the mount order, since only a chat holds threads and direct messages, then the first mail list when none chats, which copies it to the other notifier mounts, and a copy to its own mount's notifier, either skipped when its mount is gone or none is mounted; a person's notice to the first notifier that sends on its channel; a finding to close to the feeder of its mount, whose decision is then kept; the answer of an ask heard on the channel to that channel; and every other message to the built-in delivery.
 * @param database The worker's database, where a notice's thread is kept.
 * @param notifiers The mounted notifiers by mount id, in mount order; chats go before mail lists, each in mount order.
 * @param web The web console's address, which a notice links its run's page under, when it is set.
 * @param silencing The feeders that can close findings in their scanner, by mount id.
 * @param asks The channel asks are heard on and the filing an ask for work goes to.
 * @returns The engine's delivery.
 */
export function deliveryOf(
  database: Database,
  notifiers: ReadonlyMap<string, Notifier>,
  web: string | undefined,
  silencing: ReadonlyMap<string, Feeder> = new Map(),
  asks: Omit<AskDelivery, 'web'> = { channel: undefined, file: undefined },
): (message: OutboxMessage, signal: AbortSignal) => Promise<Result<OutboxSent, CallFailure>> {
  const ordered = [...notifiers].sort(
    ([, one], [, other]) => Number(listed(one)) - Number(listed(other)),
  );
  const [first, ...others] = ordered;
  const extras = new Map(
    others.map(([mountId, notifier]) => [extraNotifierSubscriber(mountId), notifier]),
  );
  const copies = others.map(([mountId]) => mountId);
  const senders = [...notifiers.values()].flatMap((notifier) => notifier.personal ?? []);
  return (message, signal) => {
    const page = (run: RunId) => runPage(web, run);
    if (message.subscriber === silenceSubscriber)
      return closeAndKeep(database, silencing, message, signal);
    if (message.subscriber === askSubscriber) return deliverAsk({ ...asks, web }, message, signal);
    if (message.subscriber === notifierSubscriber)
      return deliverNotice(database, first?.[1], message, signal, page, copies);
    if (message.subscriber.startsWith(extraNotifiers))
      return deliverNotice(database, extras.get(message.subscriber), message, signal, page);
    if (personOf(message.subscriber) !== undefined)
      return deliverPersonal(database, senders, message, signal, page, first?.[1]);
    return builtInDelivery(message);
  };
}

/**
 * Closes an owed finding in its scanner, then keeps the person's decision for newer records of it; a decision that cannot be kept is tried again with the close, which then changes nothing in the scanner.
 * @param database The worker's database.
 * @param silencing The feeders that can close findings, by mount id.
 * @param message The claimed outbox message.
 * @param signal Cancels the call.
 * @returns Nothing once closed and kept, or the failure.
 */
async function closeAndKeep(
  database: Database,
  silencing: ReadonlyMap<string, Feeder>,
  message: OutboxMessage,
  signal: AbortSignal,
): Promise<Result<OutboxSent, CallFailure>> {
  const closed = await deliverSilence(silencing, message, signal);
  return closed.ok ? keepDecision(database, message) : closed;
}

/**
 * Picks the feeders of a worker that can close findings in their scanner: those of mounts that set upstream = true.
 * @param sources The worker's sources.
 * @returns Those feeders by mount id.
 */
export function silencingOf(sources: Sources): ReadonlyMap<string, Feeder> {
  return new Map(
    [...sources.feeders]
      .filter(([, mounted]) => mounted.feeder.silence !== undefined)
      .map(([mount, mounted]) => [mount, mounted.feeder]),
  );
}

/**
 * Lists, for each mount whose feeder closes findings, the reasons its scanner takes a close Edgar decides itself on proof; a mount that lists none is left out.
 * @param sources The worker's sources.
 * @returns The reasons by mount.
 */
export function provenReasonsOf(sources: Sources): ReadonlyMap<string, ReadonlySet<SilenceReason>> {
  return new Map(
    [...silencingOf(sources)].flatMap(([mount, feeder]) =>
      feeder.closesOnProof === undefined || feeder.closesOnProof.length === 0
        ? []
        : [[mount, new Set(feeder.closesOnProof)] as const],
    ),
  );
}

/**
 * Says whether a notifier is a mail list rather than a chat: its sender to one person sends email.
 * @param notifier The notifier.
 * @returns True for a mail list.
 */
function listed(notifier: Notifier): boolean {
  return notifier.personal?.channel === 'email';
}
