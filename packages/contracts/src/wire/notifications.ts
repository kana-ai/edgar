import { notifyChannels, notifyEvents, reviewLevels } from '@edgar/core';
import { z } from 'zod';
import { ChatEmail } from './workspace';

/** An event a person may choose to hear about. */
export const NotifyEvent = z.enum(notifyEvents);

/** Where a person hears about an event. */
export const NotifyChannel = z.enum(notifyChannels);

/** How much EDGAR may do on a pull request you wrote before it asks you. */
const ReviewLevel = z.enum(reviewLevels);

/** Your chat account once linked, by the handle direct messages go to; never its user id. */
const ChatLink = z.discriminatedUnion('linked', [
  z.strictObject({ linked: z.literal(true), handle: z.string().min(1).max(120) }),
  z.strictObject({ linked: z.literal(false) }),
]);

/** Where EDGAR tells you things, which events go to each place, and the review level you picked for your pull requests; every event has both places. The chat service is named by the mounted chat extension, or null when none is mounted. A null review level means you picked none and are at the default, Just fix it. */
export const Notifications = z.strictObject({
  chat: ChatLink,
  chatService: z.string().min(1).max(60).nullable(),
  email: z.string().min(1).max(320),
  when: z.record(NotifyEvent, z.strictObject({ chat: z.boolean(), email: z.boolean() })),
  reviewLevel: ReviewLevel.nullable(),
});

/** Turns one event on or off in one place. */
export const NotifyChoice = z.strictObject({
  event: NotifyEvent,
  channel: NotifyChannel,
  on: z.boolean(),
});

/** Links your chat account by the address you signed in with, or by the one the chat service knows you by when you give it. */
export const ChatLinkInput = z.strictObject({ chatEmail: ChatEmail.optional() });

/** Picks your review level. */
export const ReviewLevelChoice = z.strictObject({ level: ReviewLevel });

/** Where the test email went: the address you signed in with. */
export const NotifyTestSent = z.strictObject({ sentTo: z.string().min(1).max(320) });
