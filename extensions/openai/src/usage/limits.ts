import type { ProviderLimits } from '@edgar/runtime';

/** The milliseconds of each unit a reset duration uses. */
const units: Readonly<Record<string, number>> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };

/**
 * Reads a Go-style duration such as `6m0s` or `20ms`, as OpenAI's reset headers send it.
 * @param text The header value.
 * @returns Milliseconds, or undefined when it is not a duration.
 */
function duration(text: string): number | undefined {
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
  if (parts.length === 0 || parts.map((part) => part[0]).join('') !== text) return undefined;
  return parts.reduce((total, part) => total + Number(part[1]) * (units[part[2] ?? ''] ?? 0), 0);
}

/** How OpenAI limits a credential: per model, until the reset of its requests or tokens, sent as durations. */
export const limits: ProviderLimits = {
  perModel: true,
  reset: (headers) =>
    ['x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']
      .map((name) => duration(headers.get(name)?.trim() ?? ''))
      .find((rest) => rest !== undefined && rest > 0),
};
