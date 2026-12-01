import { notifyChannels, notifyEvents } from '@edgar/core';
import { z } from 'zod';

/** An event a person may choose to hear about. */
export const NotifyEvent = z.enum(notifyEvents);

/** Where a person hears about an event. */
export const NotifyChannel = z.enum(notifyChannels);

/** Your Slack account once linked, by the handle direct messages go to; never its user id. */
const SlackLink = z.discriminatedUnion('linked', [
  z.strictObject({ linked: z.literal(true), handle: z.string().min(1).max(120) }),
  z.strictObject({ linked: z.literal(false) }),
]);

/** Where EDGAR tells you things, and which events go to each place; every event has both places. */
export const Notifications = z.strictObject({
  slack: SlackLink,
  email: z.string().min(1).max(320),
  when: z.record(NotifyEvent, z.strictObject({ slack: z.boolean(), email: z.boolean() })),
});

/** Turns one event on or off in one place. */
export const NotifyChoice = z.strictObject({
  event: NotifyEvent,
  channel: NotifyChannel,
  on: z.boolean(),
});

/** Where the test email went: the address you signed in with. */
export const NotifyTestSent = z.strictObject({ sentTo: z.string().min(1).max(320) });
