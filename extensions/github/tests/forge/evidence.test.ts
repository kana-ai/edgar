import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { evidence, logTail } from '../../src/forge/evidence';
import { answer, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const sha = '7638417db6d59f3c431d3e1f261cc637155684cd';

/**
 * Builds a forge context over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The context and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    context: { environment: { GITHUB_TOKEN: new Secret('ghp_evidence') }, fetch: fake.fetch },
    sent: fake.sent,
  };
}

/**
 * One check run as GitHub lists it.
 * @param id The run's id.
 * @param name The check's name.
 * @param fields The app, conclusion and output to put on it.
 * @returns The run.
 */
function run(
  id: number,
  name: string,
  fields: { readonly app?: string; readonly annotations?: number; readonly summary?: string } = {},
) {
  return {
    id,
    name,
    status: 'completed',
    conclusion: 'success',
    app: { slug: fields.app ?? 'github-actions' },
    output: {
      title: `${name} passed`,
      summary: fields.summary ?? null,
      annotations_count: fields.annotations ?? 0,
    },
  };
}

/**
 * GitHub's answer to a job's log: where to download it.
 * @param location The download address.
 * @returns The redirect.
 */
function moved(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

/** A log address on GitHub's log host. */
const logAddress = 'https://results-1.blob.core.windows.net/logs/job.txt?sig=abc';

describe('evidence', () => {
  test('reads each check once by name, its report, its annotations, and the end of a test job log from the log host with no token', async () => {
    const { context, sent } = contextWith([
      answer(200, {
        check_runs: [
          run(9, 'jest (1/2)', { annotations: 1, summary: 'Tests: 41 passed' }),
          run(3, 'jest (1/2)'),
          run(10, 'Security: check code', { app: 'security-scanner' }),
        ],
      }),
      answer(200, [
        {
          path: 'src/reader.test.ts',
          start_line: 12,
          annotation_level: 'warning',
          message: 'slow test',
        },
      ]),
      moved(logAddress),
      new Response('PASS src/reader.test.ts\nTests: 41 passed\n'),
    ]);
    const read = await evidence(context, 'acme/web', sha, signal);
    expect(read).toEqual({
      ok: true,
      value: [
        {
          name: 'jest (1/2)',
          verdict: 'passed',
          report: 'jest (1/2) passed\n\nTests: 41 passed',
          annotations: ['src/reader.test.ts:12: warning: slow test'],
          log: 'PASS src/reader.test.ts\nTests: 41 passed\n',
        },
        {
          name: 'Security: check code',
          verdict: 'passed',
          report: 'Security: check code passed',
          annotations: [],
          log: null,
        },
      ],
    });
    expect(sent.map((entry) => new URL(entry.url).pathname)).toEqual([
      `/repos/acme/web/commits/${sha}/check-runs`,
      '/repos/acme/web/check-runs/9/annotations',
      '/repos/acme/web/actions/jobs/9/logs',
      '/logs/job.txt',
    ]);
    expect(sent.at(-1)?.headers.get('authorization')).toBeNull();
  });

  test('keeps only the end of a long log', async () => {
    const long = `${'x'.repeat(50_000)}END`;
    const { context } = contextWith([
      answer(200, { check_runs: [run(9, 'unit tests')] }),
      moved(logAddress),
      new Response(long),
    ]);
    const read = await evidence(context, 'acme/web', sha, signal);
    const log = read.ok ? read.value[0]?.log : undefined;
    expect(log?.length).toBe(logTail);
    expect(log?.endsWith('END')).toBe(true);
  });

  test.each([
    ['a host GitHub does not send logs from', [moved('https://logs.example.com/job.txt')]],
    ['an address that is not https', [moved('http://results-1.blob.core.windows.net/job.txt')]],
    ['a log GitHub will not give', [answer(404, { message: 'Not Found' })]],
    ['a log host that refuses', [moved(logAddress), new Response('gone', { status: 403 })]],
  ])('reads no log from %s, and the check keeps its report', async (_name, answers) => {
    const { context, sent } = contextWith([
      answer(200, { check_runs: [run(9, 'unit tests')] }),
      ...answers,
    ]);
    const read = await evidence(context, 'acme/web', sha, signal);
    expect(read.ok && read.value[0]).toMatchObject({ report: 'unit tests passed', log: null });
    expect(sent).toHaveLength(1 + answers.length);
  });

  test('annotations GitHub will not give leave the check with none', async () => {
    const { context } = contextWith([
      answer(200, { check_runs: [run(10, 'lint', { annotations: 2 })] }),
      answer(500, { message: 'Server Error' }),
    ]);
    const read = await evidence(context, 'acme/web', sha, signal);
    expect(read.ok && read.value[0]?.annotations).toEqual([]);
  });

  test('a list GitHub will not give is the failure, and a bad commit sends nothing', async () => {
    const failed = contextWith([answer(404, { message: 'Not Found' })]);
    const read = await evidence(failed.context, 'acme/web', sha, signal);
    expect(read.ok ? undefined : read.error.code).toBe('error_github_not_found');
    const bad = contextWith([]);
    const refused = await evidence(bad.context, 'acme/web', 'main', signal);
    expect(refused.ok ? undefined : refused.error.code).toBe('error_github_name_invalid');
    expect(bad.sent).toHaveLength(0);
  });
});
