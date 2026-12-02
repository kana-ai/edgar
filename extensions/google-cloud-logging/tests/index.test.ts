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
  ])('refuses %s', (_case, options) => {
    const parsed = googleCloudLogging.definition.options.safeParse({
      projectId: 'shop-prod-381',
      ...options,
    });
    expect(parsed.success).toBe(false);
  });
});
