import {
  err,
  ok,
  problem,
  untrusted,
  type CardRequest,
  type ChannelEvent,
  type ChatActor,
  type FiledCard,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { errors } from '../../src/error';
import { askLines, fileAsk, titleOf } from '../../src/process/asks';
import { createLogger } from '../../src/process/logger';

const thread = 'C0ASKS00001:1795701157.992089';

const card: FiledCard = { key: 'ENG-7', url: 'https://linear.app/example/issue/ENG-7' };

const broken: ProviderError = {
  ...problem(errors, 'error_question_closed', { question: 'q' }),
  retry: 'temporary',
  progress: 'refused',
  provider: 'linear',
  operation: 'issue.create',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/**
 * Builds a message a person wrote.
 * @param text What they wrote.
 * @param who Their address and trust.
 * @param who.email Their address, if the chat shares it.
 * @param who.trust Whether they are on the team.
 * @param opens Whether it starts its thread.
 * @param id The message's own id.
 * @returns The event.
 */
function message(
  text: string,
  who: { readonly email?: string | undefined; readonly trust?: ChatActor['trust'] } = {},
  opens = true,
  id = thread,
): Extract<ChannelEvent, { readonly kind: 'message' }> {
  const actor: ChatActor = {
    id: 'U1',
    email: 'email' in who ? who.email : 'ana@example.com',
    trust: who.trust ?? 'team',
  };
  return { kind: 'message', text: untrusted(text), actor, thread, id, opens };
}

/**
 * Builds the ask dependencies over a filing that answers as given, recording what was filed, said and logged.
 * @param answer What the filing answers, or none for no tracker that files cards.
 * @returns The dependencies and the records.
 */
function harness(answer: Result<FiledCard, ProviderError> | 'none' = ok(card)) {
  const filed: CardRequest[] = [];
  const said: string[] = [];
  const lines: string[] = [];
  const file =
    answer === 'none'
      ? undefined
      : async (request: CardRequest) => {
          filed.push(request);
          return answer;
        };
  const dependencies = {
    mayAsk: (email: string) => email !== 'vic@example.com',
    file,
    reply: async (to: string, text: string) => {
      said.push(`${to} ${text}`);
    },
    logger: createLogger((line) => {
      lines.push(line);
    }),
  };
  return { dependencies, filed, said, lines };
}

const signal = new AbortController().signal;

describe('fileAsk', () => {
  test('files a colleague ask as a card keyed by its message, then says where it is', async () => {
    const { dependencies, filed, said } = harness();
    const ask = message('<@U0BOT00001> In the playground, add the uptime to the health check.');
    expect(await fileAsk(dependencies, ask, signal)).toBe('accepted');
    expect(filed).toEqual([
      {
        key: `chat:${thread}`,
        title: 'In the playground, add the uptime to the health check.',
        body: 'In the playground, add the uptime to the health check.\n\nAsked in chat by ana@example.com.',
      },
    ]);
    expect(said).toEqual([
      `${thread} ${askLines.working}`,
      `${thread} Filed ENG-7 and assigned it to myself - follow it there: ${card.url}`,
    ]);
  });

  test('files each mention in one thread as its own card, replying in that thread', async () => {
    const { dependencies, filed, said } = harness();
    const first = message('fix the login', {}, true, 'C0ASKS00001:1795710000.000100');
    const second = message('fix the logout', {}, true, 'C0ASKS00001:1795710002.000300');
    expect(await fileAsk(dependencies, first, signal)).toBe('accepted');
    expect(await fileAsk(dependencies, second, signal)).toBe('accepted');
    expect(filed.map((request) => request.key)).toEqual([
      'chat:C0ASKS00001:1795710000.000100',
      'chat:C0ASKS00001:1795710002.000300',
    ]);
    expect(said.every((line) => line.startsWith(`${thread} `))).toBe(true);
  });

  test('tells an outsider or a person with no address that it answers only colleagues, and files nothing', async () => {
    const { dependencies, filed, said } = harness();
    const outcomes = [
      await fileAsk(dependencies, message('do it', { trust: 'outside' }), signal),
      await fileAsk(dependencies, message('do it', { email: undefined }), signal),
    ];
    expect(outcomes).toEqual(['refused', 'refused']);
    expect(filed).toEqual([]);
    expect(said).toEqual([`${thread} ${askLines.outside}`, `${thread} ${askLines.outside}`]);
  });

  test('tells a colleague who is not an operator or admin to ask one, and files nothing', async () => {
    const { dependencies, filed, said } = harness();
    const ask = message('do it', { email: 'vic@example.com' });
    expect(await fileAsk(dependencies, ask, signal)).toBe('refused');
    expect(filed).toEqual([]);
    expect(said).toEqual([`${thread} ${askLines.role}`]);
  });

  test('leaves a reply under its own post alone', async () => {
    const { dependencies, filed, said } = harness();
    expect(await fileAsk(dependencies, message('thanks', {}, false), signal)).toBe('refused');
    expect(filed).toEqual([]);
    expect(said).toEqual([]);
  });

  test('asks what to do for a bare mention, and says filing is not set up without a tracker', async () => {
    const bare = harness();
    expect(await fileAsk(bare.dependencies, message('<@U0BOT00001>  '), signal)).toBe('refused');
    expect(bare.said).toEqual([`${thread} ${askLines.empty}`]);
    const unset = harness('none');
    expect(await fileAsk(unset.dependencies, message('do it'), signal)).toBe('refused');
    expect(unset.said).toEqual([`${thread} ${askLines.unset}`]);
  });

  test('says a filing failed and logs its code, never the ask', async () => {
    const { dependencies, said, lines } = harness(err(broken));
    expect(await fileAsk(dependencies, message('rotate the secret hunter2'), signal)).toBe(
      'refused',
    );
    expect(said.at(-1)).toBe(`${thread} ${askLines.failed}`);
    expect(lines.join('\n')).toContain('error_question_closed');
    expect(lines.join('\n')).not.toContain('hunter2');
  });
});

describe('titleOf', () => {
  test('drops the mentions, joins the lines and cuts a long ask to 80 characters', () => {
    expect(titleOf('<@U0BOT00001>\nfix   the\nlogin')).toBe('fix the login');
    const long = titleOf(`<@U0BOT00001> ${'word '.repeat(40)}`);
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
  });
});
