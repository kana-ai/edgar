import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

/** One dated price row, in micro-dollars per million tokens. */
export interface Price {
  readonly id: string;
  readonly model: string;
  readonly effectiveAt: Date;
  readonly inputMicroUsdPerMtok: number;
  readonly cacheReadMicroUsdPerMtok: number;
  readonly cacheWriteMicroUsdPerMtok: number;
  readonly outputMicroUsdPerMtok: number;
}

/**
 * Finds the price of a model in force at a time: the latest row that took effect at or before it.
 * @param prices Every dated price row.
 * @param model The model the request named.
 * @param at When the request was made.
 * @returns The price, or `error_price_missing`.
 */
export function priceAt(prices: readonly Price[], model: string, at: Date): Result<Price, Problem> {
  const inForce = prices
    .filter((price) => price.model === model && price.effectiveAt.getTime() <= at.getTime())
    .toSorted((left, right) => right.effectiveAt.getTime() - left.effectiveAt.getTime());
  const price = inForce[0];
  return price === undefined
    ? err(problem(errors, 'error_price_missing', { model, at: at.toISOString() }))
    : ok(price);
}
