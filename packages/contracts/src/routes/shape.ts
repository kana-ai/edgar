import type { z } from 'zod';
import type { RefusalCode } from '../outcome/refusal';
import type { Role } from '../wire/fields';

/** One route of the API: how it is called, who may call it, what it takes and answers, and how the tools and the command line expose it. */
export interface Route {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: `/v1/${string}`;
  readonly role: Role;
  readonly input: z.ZodObject;
  readonly output: z.ZodType;
  readonly refusals: readonly RefusalCode[];
  readonly mcp: false | { readonly name: string; readonly description: string };
  /** `stdin` names a secret field the command reads from standard input, never from an argument. */
  readonly cli: false | { readonly command: readonly string[]; readonly stdin?: string };
}

/** What any signed-in read can be refused for. */
export const readRefusals = [
  'not_authenticated',
  'not_permitted',
  'invalid_input',
  'rate_limited',
  'unavailable',
] as const satisfies readonly RefusalCode[];

/** What a read of one thing can be refused for. */
export const findRefusals = [
  ...readRefusals,
  'not_found',
] as const satisfies readonly RefusalCode[];

/** What an action on one thing can be refused for. */
export const actRefusals = [
  ...findRefusals,
  'conflict',
  'stale',
] as const satisfies readonly RefusalCode[];
