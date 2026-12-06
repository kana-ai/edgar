import { describe, expect, test } from 'bun:test';
import { scanDiff } from '../../src/sandbox/scan';

const encoder = new TextEncoder();
const shapes = {
  github: `ghp_${'a1B2'.repeat(9)}`,
  github_pat: `github_pat_${'x'.repeat(22)}_${'Y'.repeat(59)}`,
  aws: `AKIA${'ABCD2345'.repeat(2)}`,
  private_key: `-----BEGIN OPENSSH ${'PRIVATE'} KEY-----`,
  slack: `xoxb-${'1234567890'}-abcdefghij`,
  anthropic: `sk-ant-api03-${'q'.repeat(40)}`,
  openai_project: `sk-proj-${'r'.repeat(40)}`,
  openai_legacy: `sk-${'s'.repeat(20)}T3BlbkFJ${'t'.repeat(20)}`,
  linear: `lin_api_${'u'.repeat(40)}`,
  google: `AIza${'v'.repeat(35)}`,
  stripe: `sk_live_${'w'.repeat(24)}`,
  stripe_restricted: `rk_live_${'w'.repeat(24)}`,
  npm: `npm_${'z'.repeat(36)}`,
  aws_session: `ASIA${'ABCD2345'.repeat(2)}`,
  slack_app: 'xapp-1-A0123456-7890-abcdef',
  github_server: `ghs_${'a1B2'.repeat(9)}`,
  edgar_pat: `edgar_pat_${'k9_Q'.repeat(10)}abc`,
};
const cases = [
  ['a GitHub token', shapes.github, 'github'],
  ['a GitHub fine-grained token', shapes.github_pat, 'github'],
  ['an AWS access key', shapes.aws, 'aws'],
  ['a private key block', shapes.private_key, 'private_key'],
  ['a Slack token', shapes.slack, 'slack'],
  ['an Anthropic key', shapes.anthropic, 'anthropic'],
  ['an OpenAI project key', shapes.openai_project, 'openai'],
  ['an OpenAI legacy key', shapes.openai_legacy, 'openai'],
  ['a Linear key', shapes.linear, 'linear'],
  ['a Google API key', shapes.google, 'google'],
  ['a Stripe live key', shapes.stripe, 'stripe'],
  ['an npm token', shapes.npm, 'npm'],
  ['a Stripe restricted key', shapes.stripe_restricted, 'stripe'],
  ['an AWS session key', shapes.aws_session, 'aws'],
  ['a Slack app token', shapes.slack_app, 'slack'],
  ['a GitHub server token', shapes.github_server, 'github'],
  ['an EDGAR access token', shapes.edgar_pat, 'edgar_pat'],
] as const;

/**
 * Builds a one-file unified diff that adds the given lines after one context line.
 * @param added The added lines, without their marker.
 * @returns The diff text.
 */
function diffAdding(added: readonly string[]): string {
  const body = added.map((line) => `+${line}`).join('\n');
  return `diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -10,2 +10,${added.length + 2} @@\n const kept = 1;\n${body}\n-const removed = 2;\n const end = 3;\n`;
}

/**
 * Streams a text in chunks of a fixed byte size.
 * @param text The text.
 * @param size The chunk size in bytes.
 * @returns The chunks.
 */
async function* chunks(text: string, size = 64): AsyncGenerator<Uint8Array> {
  const bytes = encoder.encode(text);
  for (let start = 0; start < bytes.length; start += size) {
    yield bytes.subarray(start, start + size);
  }
}

/**
 * Builds an options bag with a signal that never fires.
 * @returns The options.
 */
function patient(): { signal: AbortSignal } {
  return { signal: new AbortController().signal };
}

describe('scanDiff', () => {
  test('passes a clean diff', async () => {
    const diff = diffAdding(['const task = "sk-short";', 'const name = "lin_api";']);
    expect(await scanDiff(chunks(diff), [], patient())).toEqual({ ok: true, value: undefined });
  });

  test.each(cases)(
    'finds %s in an added line, with its file and line',
    async (_case, value, rule) => {
      const diff = diffAdding(['const ok = 1;', `const key = "${value}";`]);
      expect(await scanDiff(chunks(diff), [], patient())).toEqual({
        ok: false,
        error: { reason: 'secrets', findings: [{ file: 'src/app.ts', line: 12, rule }] },
      });
    },
  );

  test.each([
    ['a non-ASCII name', 'caf\\303\\251.ts', 'café.ts'],
    ['a name with a tab', 'one\\ttwo.ts', 'one\ttwo.ts'],
  ])(
    'names the file of a finding by its real name when git quotes %s',
    async (_case, quoted, file) => {
      const diff = diffAdding([`const key = "${shapes.github}";`])
        .replaceAll('a/src/app.ts', `"a/${quoted}"`)
        .replaceAll('b/src/app.ts', `"b/${quoted}"`);
      expect(await scanDiff(chunks(diff), [], patient())).toEqual({
        ok: false,
        error: { reason: 'secrets', findings: [{ file, line: 11, rule: 'github' }] },
      });
    },
  );

  test("finds a service account's private_key value with its key block", async () => {
    const line = `  "private_key": "-----BEGIN ${'PRIVATE'} KEY-----\\nMIIEvQ${'Ef'.repeat(30)}\\n",`;
    expect(await scanDiff(chunks(diffAdding([line])), [], patient())).toEqual({
      ok: false,
      error: {
        reason: 'secrets',
        findings: [
          { file: 'src/app.ts', line: 11, rule: 'private_key' },
          { file: 'src/app.ts', line: 11, rule: 'service_account' },
        ],
      },
    });
  });

  test('passes ordinary words and hashes', async () => {
    const diff = diffAdding([
      'const task = "the task-runner";',
      'const commit = "4f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39";',
      'const digest = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";',
      '"private_key": "short"',
    ]);
    expect(await scanDiff(chunks(diff), [], patient())).toEqual({ ok: true, value: undefined });
  });

  test('finds a credential store value of 8 characters or more, and ignores a shorter one', async () => {
    const diff = diffAdding(['url = "https://example.com/?key=hunter22secret"', 'pin = "4821"']);
    expect(await scanDiff(chunks(diff), ['hunter22secret', '4821'], patient())).toEqual({
      ok: false,
      error: { reason: 'secrets', findings: [{ file: 'src/app.ts', line: 11, rule: 'stored' }] },
    });
  });

  test('never reports the matched value', async () => {
    const diff = diffAdding([shapes.github, 'hunter22secret']);
    const scanned = await scanDiff(chunks(diff), ['hunter22secret'], patient());
    expect(scanned.ok).toBe(false);
    expect(JSON.stringify(scanned)).not.toContain(shapes.github);
    expect(JSON.stringify(scanned)).not.toContain('hunter22secret');
  });

  test('ignores removed lines, context lines and file headers', async () => {
    const diff = `diff --git a/${shapes.aws} b/${shapes.aws}\n--- a/${shapes.aws}\n+++ b/${shapes.aws}\n@@ -1,2 +1,2 @@\n-${shapes.github}\n ${shapes.slack}\n+const clean = true;\n`;
    expect(await scanDiff(chunks(diff), [], patient())).toEqual({ ok: true, value: undefined });
  });

  test('scans an added line whose text itself starts with ++', async () => {
    const diff = diffAdding([`++ ${shapes.npm}`]);
    expect(await scanDiff(chunks(diff), [], patient())).toMatchObject({
      ok: false,
      error: { findings: [{ line: 11, rule: 'npm' }] },
    });
  });

  test('counts lines across hunks and files', async () => {
    const second = `diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts\n@@ -1 +1,2 @@\n first\n+${shapes.linear}\n@@ -40,0 +41 @@\n+${shapes.google}\n`;
    expect(await scanDiff(chunks(diffAdding(['a']) + second), [], patient())).toMatchObject({
      ok: false,
      error: {
        findings: [
          { file: 'b.ts', line: 2, rule: 'linear' },
          { file: 'b.ts', line: 41, rule: 'google' },
        ],
      },
    });
  });

  test('finds a key and a stored value that straddle chunk boundaries', async () => {
    const diff = diffAdding([`é ${shapes.anthropic}`, '€ hunter22secret']);
    expect(await scanDiff(chunks(diff, 1), ['hunter22secret'], patient())).toMatchObject({
      ok: false,
      error: {
        findings: [
          { line: 11, rule: 'anthropic' },
          { line: 12, rule: 'stored' },
        ],
      },
    });
  });

  test('reads a ReadableStream', async () => {
    const stream = new Response(diffAdding([shapes.stripe])).body ?? new ReadableStream();
    expect(await scanDiff(stream, [], patient())).toMatchObject({
      ok: false,
      error: { findings: [{ rule: 'stripe' }] },
    });
  });

  test('refuses when the stream fails', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.error(new Error('pipe closed')),
    });
    expect(await scanDiff(broken, [], patient())).toEqual({
      ok: false,
      error: { reason: 'unreadable' },
    });
  });

  test('refuses when the signal fires on a stalled stream', async () => {
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) });
    expect(await scanDiff(stalled, [], { signal: AbortSignal.timeout(20) })).toEqual({
      ok: false,
      error: { reason: 'aborted' },
    });
  });

  test('refuses at once when the signal has already fired', async () => {
    expect(await scanDiff(chunks(diffAdding(['a'])), [], { signal: AbortSignal.abort() })).toEqual({
      ok: false,
      error: { reason: 'aborted' },
    });
  });

  test('refuses an input above the size bound', async () => {
    const diff = diffAdding(['x'.repeat(2000)]);
    expect(await scanDiff(chunks(diff), [], { ...patient(), maxBytes: 1024 })).toEqual({
      ok: false,
      error: { reason: 'too_large', limit: 1024 },
    });
  });
});
