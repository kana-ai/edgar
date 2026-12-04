import { refused, type Client } from '@edgar/contracts';
import { describe, expect, it } from 'bun:test';
import { helpOf, matchCommand, parseCommand, runCommand } from '../../src/commands/routes';

const runId = '0195f0a0-0000-7000-8000-0000000000aa';

/**
 * Builds a client that records each call and answers with one outcome.
 * @param answer What every call answers.
 * @returns The client and its calls.
 */
function recording(answer: Awaited<ReturnType<Client['invoke']>>) {
  const calls: { name: string; input: unknown }[] = [];
  const client: Client = {
    call: () => Promise.reject(new Error('the command line only invokes')),
    extension: () => Promise.reject(new Error('the command line only invokes')),
    invoke: async (name, input) => {
      calls.push({ name, input });
      return answer;
    },
  };
  return { client, calls };
}

/**
 * Runs one command line and captures what it wrote.
 * @param argv The arguments.
 * @param client The client.
 * @param signal The interrupt signal.
 * @param stdin What standard input holds.
 * @returns The exit code and the lines written.
 */
async function run(
  argv: readonly string[],
  client: Client,
  signal = new AbortController().signal,
  stdin = '',
) {
  const printed: string[] = [];
  const failed: string[] = [];
  const match = matchCommand(argv);
  if (match === undefined) return { code: -1, printed, failed };
  const code = await runCommand(
    match,
    client,
    {
      print: (line) => {
        printed.push(line);
      },
      fail: (line) => {
        failed.push(line);
      },
    },
    signal,
    () => Promise.resolve(stdin),
  );
  return { code, printed, failed };
}

describe('commands from the route table', () => {
  it('matches the longest command and leaves the rest', () => {
    expect(matchCommand(['runs', 'list', '--limit', '5'])).toEqual({
      name: 'runsList',
      rest: ['--limit', '5'],
    });
    expect(matchCommand(['nothing'])).toBeUndefined();
  });

  it('reads path parameters as positionals and typed flags, in both flag forms', () => {
    const parsed = parseCommand('runsCancel', [
      runId,
      '--expected-version',
      '3',
      '--reason=stop now',
    ]);
    expect(parsed).toEqual({
      ok: true,
      value: { input: { runId, expectedVersion: 3, reason: 'stop now' }, json: false, help: false },
    });
  });

  it('reads a feed switch and a card run, a card link included, from their positionals', () => {
    const link = 'https://tracker.example.com/acme/issue/ENG-412/fix-the-login';
    const pause = matchCommand(['feeds', 'pause', 'acme', 'linear']);
    const card = matchCommand(['run', 'card', 'acme', link, '--mount', 'linear']);
    expect([pause?.name, card?.name]).toEqual(['feedsPause', 'cardsRun']);
    expect(parseCommand('feedsResume', ['acme', 'linear'])).toEqual({
      ok: true,
      value: { input: { projectId: 'acme', mountId: 'linear' }, json: false, help: false },
    });
    expect(parseCommand('cardsRun', card?.rest ?? [])).toEqual({
      ok: true,
      value: {
        input: { projectId: 'acme', cardId: link, mount: 'linear' },
        json: false,
        help: false,
      },
    });
    expect(helpOf('cardsRun')).toBe(
      'edgar run card <projectId> <cardId> [--mount <string>] [--json]',
    );
  });

  it('refuses an unknown flag, a flag without a value and an extra argument', () => {
    expect(parseCommand('runsList', ['--colour', 'red']).ok).toBe(false);
    expect(parseCommand('runsList', ['--limit']).ok).toBe(false);
    expect(parseCommand('runsList', ['extra']).ok).toBe(false);
  });

  it('collects a list field from repeated or comma-separated flags', () => {
    expect(
      parseCommand('memoriesCapture', [
        '--project',
        'web',
        '--content',
        'Use bun.',
        '--tags',
        'tooling, build',
        '--tags=runtime',
      ]),
    ).toMatchObject({
      ok: true,
      value: {
        input: { project: 'web', content: 'Use bun.', tags: ['tooling', 'build', 'runtime'] },
      },
    });
  });

  it('builds the usage line from the schema', () => {
    expect(helpOf('runsCancel')).toBe(
      'edgar runs stop <runId> --expected-version <integer> [--reason <string>] [--quiet <boolean>] [--json]',
    );
  });

  it('prints the outcome as it came with --json and exits 0', async () => {
    const outcome = { ok: true, value: { runs: [], nextCursor: null } } as const;
    const { client, calls } = recording(outcome);
    const answer = await run(['runs', 'list', '--json'], client);
    expect(answer.code).toBe(0);
    expect(answer.printed).toEqual([JSON.stringify(outcome)]);
    expect(calls).toEqual([{ name: 'runsList', input: {} }]);
  });

  it('exits 1 on a refusal and prints its message and fix', async () => {
    const { client } = recording(
      refused('not_found', 'No such run.', 'List runs with edgar runs list.'),
    );
    const answer = await run(['runs', 'show', runId], client);
    expect(answer.code).toBe(1);
    expect(answer.failed).toEqual(['No such run.\nfix: List runs with edgar runs list.']);
  });

  it('exits 2 on missing or invalid input without calling the API', async () => {
    const { client, calls } = recording(refused('unavailable', 'x'));
    expect((await run(['runs', 'stop', runId], client)).code).toBe(2);
    expect((await run(['runs', 'show', 'not-a-uuid'], client)).code).toBe(2);
    expect(calls).toEqual([]);
  });

  it('exits 130 when interrupted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { client } = recording(refused('unavailable', 'Edgar could not be reached in time.'));
    expect((await run(['runs', 'show', runId], client, controller.signal)).code).toBe(130);
  });

  it('reads a credential value from stdin and refuses it as an argument', async () => {
    const sentinel = 'sentinel-cli-token-0b7d';
    const { client, calls } = recording(refused('unavailable', 'Not served.'));
    await run(
      ['credentials', 'add', '--provider', 'anthropic', '--kind', 'subscription'],
      client,
      undefined,
      `${sentinel}\n`,
    );
    const flagged = parseCommand('credentialsAdd', ['--value', sentinel]);
    expect(calls).toEqual([
      {
        name: 'credentialsAdd',
        input: { provider: 'anthropic', kind: 'subscription', value: sentinel },
      },
    ]);
    expect(flagged).toEqual({
      ok: false,
      error: '--value is read from stdin, never from an argument.',
    });
    expect(helpOf('credentialsAdd')).toBe(
      'edgar credentials add --provider <string> --kind <string> [--json] < value on stdin',
    );
  });
});
