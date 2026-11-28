import { z } from 'zod';

/** Every way a request can be refused that a caller has to handle. */
export const refusalCodes = [
  'not_authenticated',
  'not_permitted',
  'not_found',
  'invalid_input',
  'conflict',
  'stale',
  'config_invalid',
  'rate_limited',
  'unavailable',
] as const;

/** One code from `refusalCodes`. */
export type RefusalCode = (typeof refusalCodes)[number];

/** The HTTP status each refusal answers with. */
export const refusalStatus = {
  not_authenticated: 401,
  not_permitted: 403,
  not_found: 404,
  invalid_input: 400,
  conflict: 409,
  stale: 409,
  config_invalid: 422,
  rate_limited: 429,
  unavailable: 503,
} as const satisfies Record<RefusalCode, number>;

/** A refusal as it travels: a fixed message safe to show, the one thing to do, and an error id when a server log holds more. */
export const Refusal = z.strictObject({
  code: z.enum(refusalCodes),
  message: z.string().max(500),
  fix: z.string().max(500).optional(),
  errorId: z.string().max(64).optional(),
});

/** A parsed refusal. */
export type Refusal = z.output<typeof Refusal>;
