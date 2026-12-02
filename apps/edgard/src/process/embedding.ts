import { embedMissing } from '@edgar/agents';
import { ok, type Embedder, type Environment } from '@edgar/core';
import type { Database } from '@edgar/database';
import type { ModelProvider } from '@edgar/runtime';
import { watchLoop } from './feeds';
import type { Logger } from './logger';

/**
 * Builds the embedder memory search uses: the first mounted provider that embeds and whose API key is set.
 * @param providers The model providers of the mounted runtimes.
 * @param environment The workspace's variables, with the providers' keys resolved.
 * @param send Sends the requests.
 * @returns The embedder, or undefined when no provider can embed, which leaves search to words.
 */
export function embedderOf(
  providers: readonly Pick<ModelProvider, 'embedder' | 'variables'>[],
  environment: Environment,
  send: (url: string, init: RequestInit) => Promise<Response>,
): Embedder | undefined {
  for (const { embedder, variables } of providers) {
    const key = environment[variables.apiKey];
    if (embedder !== undefined && key !== undefined && key !== '') return embedder(key, send);
  }
  return undefined;
}

/**
 * Embeds accepted memories in the background, once a minute, so saving a memory never waits on the provider; a failure is logged when its code changes.
 * @param database The worker's database.
 * @param embedder The embedder, undefined when no provider can embed.
 * @param signal Stops the loop.
 * @param logger Where passes and failures are logged.
 * @returns The loop, done once stopped.
 */
export function embeddingLoop(
  database: Database,
  embedder: Embedder | undefined,
  signal: AbortSignal,
  logger: Logger,
): Promise<void> {
  if (embedder === undefined) return Promise.resolve();
  let told: string | undefined;
  const pass = async () => {
    const tally = await embedMissing(database, embedder, signal);
    if (!tally.ok) return tally;
    const { checked, failure } = tally.value;
    if (failure !== undefined && failure.code !== told)
      logger.log('warn', 'memory not embedded', { code: failure.code, reason: failure.message });
    told = failure?.code;
    return ok({ checked });
  };
  return watchLoop('embedding', pass, signal, logger);
}
