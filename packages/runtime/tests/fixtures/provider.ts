import { z } from 'zod';
import type { UsageFold } from '../../src/port/provider';
import type { ProxyRoute } from '../../src/proxy/server';

/** The token counts a captured stream event carries. */
const counts = z.object({ input_tokens: z.int().optional(), output_tokens: z.int().optional() });

/** A captured stream event: the start names the model and the first counts, a delta updates them. */
const StreamEvent = z.object({
  type: z.string(),
  message: z.object({ model: z.string(), usage: counts }).optional(),
  usage: counts.optional(),
});

/** The usage fold the proxy tests meter the captured stream with, as a provider gives the proxy its own. */
const streamFold: UsageFold = (usage, payload) => {
  const event = StreamEvent.safeParse(payload);
  if (!event.success) return usage;
  const fields = event.data.message?.usage ?? event.data.usage;
  if (fields === undefined) return usage;
  return {
    ...usage,
    model: event.data.message?.model ?? usage.model,
    inputTokens: fields.input_tokens ?? usage.inputTokens,
    outputTokens: fields.output_tokens ?? usage.outputTokens,
    complete: usage.complete || event.data.type === 'message_delta',
  };
};

/** The body the test provider's calls accept: any object that names a model. */
const named = z.looseObject({ model: z.string() });

/**
 * Builds the provider the proxy tests route through: a metered call and a free token count, a subscription signed as a bearer and an API key in x-api-key, the account of a login in its own header, and the body sent as it came.
 * @param prefix The proxy path its calls arrive under.
 * @param host Its upstream host.
 * @returns The route.
 */
export function testRoute(prefix: string, host: string): ProxyRoute {
  return {
    prefix,
    host,
    usage: streamFold,
    calls: new Map([
      ['/v1/messages', { body: named, metered: true }],
      ['/v1/messages/count_tokens', { body: named, metered: false }],
    ]),
    outgoing: (request, credential) => ({
      url: `https://${host}${request.call}${request.search}`,
      headers: {
        ...(credential.kind === 'subscription'
          ? { authorization: `Bearer ${credential.value}` }
          : { 'x-api-key': credential.value }),
        ...(credential.account === undefined ? {} : { 'x-account': credential.account }),
      },
      body: request.body,
    }),
  };
}
