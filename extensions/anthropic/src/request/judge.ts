import type { ProviderJudge } from '@edgar/runtime';
import { z } from 'zod';

/** The part of a Messages answer a judgement is read from. */
const Answer = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().max(20_000).optional() })).max(20),
});

/** The judge's model: small and quick, as it judges one tool call at a time. */
const model = 'claude-haiku-5-5';

/** Asks the small Claude model one question through the Messages API, and reads the text of its answer. */
export const judge: ProviderJudge = {
  model,
  request: ({ prompt, token, maximumTokens }) => ({
    path: '/v1/messages',
    headers: { 'x-api-key': token, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model,
      max_tokens: maximumTokens,
      messages: [{ role: 'user', content: prompt }],
    }),
  }),
  read: (answer) => {
    const parsed = Answer.safeParse(answer);
    if (!parsed.success) return undefined;
    const text = parsed.data.content.flatMap((part) =>
      part.type === 'text' && part.text !== undefined ? [part.text] : [],
    );
    return text.length === 0 ? undefined : text.join('');
  },
};
