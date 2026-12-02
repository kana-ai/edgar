import type { ProviderError } from '../errors/provider';
import type { Result } from '../result/value';

/** One text's embedding, tagged with the model that made it; vectors of different models never compare. */
export interface Embedding {
  readonly model: string;
  readonly vector: readonly number[];
  /** How many tokens the provider counted, when it says. */
  readonly tokens?: number;
}

/** Turns text into an embedding; memory depends only on this port, so tests never call a provider. */
export interface Embedder {
  readonly model: string;
  readonly embed: (text: string, signal: AbortSignal) => Promise<Result<Embedding, ProviderError>>;
}
