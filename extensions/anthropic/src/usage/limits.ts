import type { ProviderLimits } from '@edgar/runtime';

/** Anthropic's reset headers, in the order they are read: the unified reset in Unix seconds, then the per-limit resets as dates. */
const resets: readonly { readonly name: string; readonly at: (text: string) => number }[] = [
  { name: 'anthropic-ratelimit-unified-reset', at: (text) => Number(text) * 1000 },
  { name: 'anthropic-ratelimit-requests-reset', at: (text) => Date.parse(text) },
  { name: 'anthropic-ratelimit-tokens-reset', at: (text) => Date.parse(text) },
];

/** How Anthropic limits a credential: across every model, until the first reset its headers name. */
export const limits: ProviderLimits = {
  perModel: false,
  reset: (headers, now) =>
    resets
      .map(({ name, at }) => {
        const text = headers.get(name);
        return text === null ? Number.NaN : at(text.trim()) - now;
      })
      .find((rest) => Number.isFinite(rest) && rest > 0),
};
