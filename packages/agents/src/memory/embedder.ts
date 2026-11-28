import type { ProviderError, Result } from '@edgar/core';

/** One text's embedding, tagged with the model that made it; vectors of different models never compare. */
export interface Embedding {
  readonly model: string;
  readonly vector: readonly number[];
}

/** Turns text into an embedding; memory depends only on this port, so tests never call a provider. */
export interface Embedder {
  readonly model: string;
  readonly embed: (text: string, signal: AbortSignal) => Promise<Result<Embedding, ProviderError>>;
}

/**
 * Writes a vector in the text form pgvector reads.
 * @param vector The vector.
 * @returns The vector as text, such as [0.1,0.2].
 */
export function vectorText(vector: readonly number[]): string {
  return `[${vector.join(',')}]`;
}
