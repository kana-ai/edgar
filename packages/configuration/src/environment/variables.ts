import { secret } from '@edgar/core';
import { z } from 'zod';
import { EdgarAddress } from './address';

/** The variables Edgar itself reads: where the workspace is, where edgard listens, where the CLI finds it, and the key that seals stored member credentials. */
export const EdgarVariables = z.object({
  EDGAR_WORKSPACE: z.string().min(1).default('.'),
  EDGAR_HOST: z.union([z.ipv4(), z.ipv6(), z.literal('localhost')]).default('127.0.0.1'),
  EDGAR_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
  EDGAR_SOCKET: z
    .string()
    .regex(/^\/[A-Za-z0-9._/-]{1,99}$/, 'use an absolute path of at most 100 characters')
    .optional(),
  EDGAR_RELEASE: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'use letters, digits, dots, dashes and underscores')
    .default('development'),
  EDGAR_URL: EdgarAddress.optional(),
  EDGAR_TOKEN: secret.optional(),
  EDGAR_SECRET_KEY: z
    .string()
    .regex(
      /^[A-Za-z0-9+/]{43}=$/,
      'use 32 random bytes in base64 (44 characters), such as the output of openssl rand -base64 32',
    )
    .pipe(secret)
    .optional(),
});
/** The variables Edgar itself reads, parsed. */
export type EdgarVariables = z.infer<typeof EdgarVariables>;
