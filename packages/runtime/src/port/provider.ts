import type { Usage } from './types';

/** The ids of the model providers whose requests the proxy knows how to check and sign.
 * shortcut: request checks and signing still branch on these ids; they move into each provider, and this list goes, when a third provider lands. */
export type Vendor = 'anthropic' | 'openai';

/** Reads one event or whole answer of a model provider into the usage counted so far; anything it does not recognise leaves the usage as it was. */
export type UsageFold = (usage: Usage, payload: unknown) => Usage;

/** The variables a model provider's credentials and clients use: the base URL and the API key a session's client reads, and the workspace variables that hold subscription tokens, each one token or a list separated by commas or newlines. */
export interface ProviderVariables {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly subscriptions: readonly string[];
}

/** A model provider the proxy reaches for the runtimes that use it: its id, its upstream host, the proxy path its calls arrive under, the base path its clients are given, its variables, and how its answers report usage. */
export interface ModelProvider {
  readonly id: Vendor;
  readonly host: string;
  readonly prefix: string;
  readonly base: string;
  readonly variables: ProviderVariables;
  readonly usage: UsageFold;
}

/**
 * Freezes a model provider, as a provider extension declares it for the runtimes that use it.
 * @param provider The provider.
 * @returns The frozen provider.
 */
export function defineProvider(provider: ModelProvider): ModelProvider {
  return Object.freeze({
    ...provider,
    variables: Object.freeze({
      ...provider.variables,
      subscriptions: Object.freeze([...provider.variables.subscriptions]),
    }),
  });
}
