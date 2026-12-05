import { describe, expect, test } from 'bun:test';
import { googleCloudLogging } from '../src/index';
import { fixture, replay, serviceAccount } from './fixtures/replay';

const signal = new AbortController().signal;

describe('googleCloudLogging', () => {
  test('routes each incident to the project of the service that wrote it', async () => {
    const { json } = await serviceAccount();
    const token = Response.json({
      access_token: 'ya29.test',
      expires_in: 3600,
      token_type: 'Bearer',
    });
    const { fetch } = replay([token, await fixture('entries'), Response.json({ entries: [] })]);
    const mounted = googleCloudLogging({
      projectId: 'shop-prod-381',
      services: { Checkout: 'shop' },
      defaultProject: 'platform',
    });
    const environment = { GOOGLE_APPLICATION_CREDENTIALS_JSON: json };
    const built = mounted.feeder?.({ environment, fetch });
    if (built?.ok !== true) throw new Error('the feeder was not built');
    const page = await built.value.poll(null, signal);
    if (!page.ok) throw new Error(page.error.code);
    expect(page.value.items.map((item) => item.labels.slice(2))).toEqual([
      ['svc:shop', 'default:platform'],
      ['svc:payments', 'default:platform'],
      ['svc:gcs_bucket', 'default:platform'],
    ]);
  });

  test.each([
    [
      'more services than 200',
      {
        services: Object.fromEntries(
          Array.from({ length: 201 }, (_unused, at) => [`s-${at}`, 'api']),
        ),
      },
    ],
    ['a blank service', { services: { ' ': 'api' } }],
    ['a blank project', { services: { api: ' ' } }],
    ['a blank default project', { defaultProject: '' }],
    ['a commit pattern that does not compile', { commitPattern: 'git: ([0-9a-f]+' }],
    ['a commit pattern with no capture group', { commitPattern: 'git: [0-9a-f]+' }],
    ['a commit pattern with two capture groups', { commitPattern: '(git): ([0-9a-f]+)' }],
    ['a commit pattern that ends in a backslash', { commitPattern: 'git: ([0-9a-f]+)\\' }],
    [
      'a commit pattern with a quantified group that repeats',
      { commitPattern: '(?:a+)+git: ([0-9a-f]{7})' },
    ],
    [
      'a commit pattern with a quantified alternation',
      { commitPattern: '(?:a|aa)*git: ([0-9a-f]{7})' },
    ],
    [
      'a commit pattern with two large repeats',
      { commitPattern: 'a{1,4000}a{1,4000}([0-9a-f]{7})' },
    ],
    [
      'a commit pattern with an open-ended repeat and two of up to 64',
      { commitPattern: '.*a{1,64}a{1,64}(b)' },
    ],
    [
      'a commit pattern with three repeats of up to 64',
      { commitPattern: 'a{1,64}a{1,64}a{1,64}(b)' },
    ],
    [
      'a commit pattern with many optional parts',
      { commitPattern: 'a?a?a?a?a?a?a?a?a?a?a?a?a?a?(b)' },
    ],
    [
      'a commit pattern with a large repeat and an open-ended one',
      { commitPattern: 'a{65}.*([0-9a-f]{7})' },
    ],
    [
      'a commit pattern with two open-ended repeats',
      { commitPattern: '.*.*git: ([0-9a-f]{7,40})' },
    ],
    ['a commit pattern with a backreference', { commitPattern: '(?<a>[0-9a-f]{7})\\k<a>' }],
    ['a commit pattern with a numbered backreference', { commitPattern: '([0-9a-f]{7})\\1' }],
  ])('refuses %s', (_case, options) => {
    const parsed = googleCloudLogging.definition.options.safeParse({
      projectId: 'shop-prod-381',
      ...options,
    });
    expect(parsed.success).toBe(false);
  });

  test.each([
    ['one capture group', 'git: (?<commit>[0-9a-f]{7,40})'],
    ['one open-ended repeat and escaped symbols', 'commit[=:] *\\(?([0-9a-f]{7,40})[)+*]'],
    ['small repeats and one open-ended repeat', 'build ?x{2}: *([0-9a-f]{7,40})'],
  ])('accepts a commit pattern with %s', (_case, commitPattern) => {
    const parsed = googleCloudLogging.definition.options.safeParse({
      projectId: 'shop-prod-381',
      commitPattern,
    });
    expect(parsed.success).toBe(true);
  });

  test('carries the commit id its pattern finds in a line into the incident, for routing', async () => {
    const { json } = await serviceAccount();
    const token = Response.json({
      access_token: 'ya29.test',
      expires_in: 3600,
      token_type: 'Bearer',
    });
    const entry = {
      insertId: 'flush1',
      timestamp: new Date(Date.now() - 60_000).toISOString(),
      severity: 'ERROR',
      resource: { type: 'gce_instance' },
      textPayload: 'cache flush failed | git: 3f2a9c1',
    };
    const { fetch } = replay([token, Response.json({ entries: [entry] }), Response.json({})]);
    const mounted = googleCloudLogging({
      projectId: 'shop-prod-381',
      commitPattern: 'git: ([0-9a-f]{7,40})',
    });
    const environment = { GOOGLE_APPLICATION_CREDENTIALS_JSON: json };
    const built = mounted.feeder?.({ environment, fetch });
    if (built?.ok !== true) throw new Error('the feeder was not built');
    const page = await built.value.poll(null, signal);
    if (!page.ok) throw new Error(page.error.code);
    expect(page.value.items.map((item) => [item.commit, item.seenCommit])).toEqual([
      ['3f2a9c1', undefined],
    ]);
  });
});
