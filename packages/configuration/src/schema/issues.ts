import { problem, type Problems } from '@edgar/core';
import type { z } from 'zod';
import { errors } from '../error';

/**
 * Turns schema issues into problems that name the file and the key.
 * @param file The file or place the value came from.
 * @param error The schema error.
 * @returns One problem per issue.
 */
export function issuesToProblems(file: string, error: z.ZodError): Problems {
  return error.issues.map((issue) => {
    const where = issue.path.length === 0 ? 'the top level' : issue.path.map(String).join('.');
    return issue.code === 'unrecognized_keys'
      ? problem(errors, 'error_unknown_key', {
          file,
          where,
          keys: issue.keys.map((key) => `"${key}"`).join(', '),
        })
      : problem(errors, 'error_invalid_value', { file, where, reason: issue.message });
  });
}
