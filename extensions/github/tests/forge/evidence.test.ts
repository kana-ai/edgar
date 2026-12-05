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
          definedBy: ['.github/workflows/', '.github/actions/'],
        },
        {
          name: 'Security: check code',
          verdict: 'passed',
          report: 'Security: check code passed',
          annotations: [],
          log: null,
          definedBy: [],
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
    [
      'a host that only ends like a log host',
      [moved('https://evil-blob.core.windows.net.attacker.com/job.txt')],
    ],
    ['a host that only looks like a log host', [moved('https://xblob.core.windows.net/job.txt')]],
    ['a host two labels under a log host', [moved('https://a.b.blob.core.windows.net/job.txt')]],
    ['a log host on another port', [moved('https://results-1.blob.core.windows.net:8443/job.txt')]],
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

  test('keeps the end of a log sent in many chunks, starting on a whole character', async () => {
    const text = `${'\u{1F600}'.repeat(20_000)}END`;
    const bytes = new TextEncoder().encode(text);
    const { context } = contextWith([
      answer(200, { check_runs: [run(9, 'unit tests')] }),
      moved(logAddress),
      new Response(chunked(bytes, 1_000)),
    ]);
    const read = await evidence(context, 'acme/web', sha, signal);
    expect(read.ok && read.value[0]?.log).toBe(text.slice(-(logTail - 1)));
  });

  test('reads no log past 32 MiB, and the check keeps its report', async () => {
    const mebibyte = new Uint8Array(1024 * 1024).fill(120);
    const chunks = Array.from({ length: 33 }, () => mebibyte);
    const { context } = contextWith([
      answer(200, { check_runs: [run(9, 'unit tests')] }),
      moved(logAddress),
      new Response(streamOf(chunks)),
    ]);
    const read = await evidence(context, 'acme/web', sha, signal);
    expect(read.ok && read.value[0]).toMatchObject({ report: 'unit tests passed', log: null });
  });

  test('keeps at most 40 checks, those that ran tests first, then failing ones, and reads annotations only for those', async () => {
    const lint = Array.from({ length: 44 }, (_, index) =>
      run(100 + index, `lint ${index}`, { annotations: 1 }),
    );
    const failing = { ...run(90, 'build', { annotations: 1 }), conclusion: 'failure' };
    const answers = [
      answer(200, { check_runs: [...lint, failing, run(9, 'unit tests')] }),
      moved(logAddress),
      new Response('PASS'),
      ...Array.from({ length: 39 }, () => answer(200, [])),
    ];
    const { context, sent } = contextWith(answers);
    const read = await evidence(context, 'acme/web', sha, signal);
    const names = read.ok ? read.value.map((check) => check.name) : [];
    expect(names).toHaveLength(40);
    expect(names.slice(0, 3)).toEqual(['unit tests', 'build', 'lint 0']);
    const notes = sent.filter((entry) => entry.url.includes('/annotations'));
    expect(notes).toHaveLength(39);
  });
});

/**
 * A body sent in chunks of a size, which may cut a character in two.
 * @param bytes The body.
 * @param size The bytes of each chunk.
 * @returns The stream.
 */
function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) =>
    bytes.subarray(index * size, (index + 1) * size),
  );
  return streamOf(chunks);
}

/**
 * A body sent as the given chunks.
 * @param chunks The chunks.
 * @returns The stream.
 */
function streamOf(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}
