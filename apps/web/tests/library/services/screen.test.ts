import { describe, expect, test } from 'bun:test';
import { createClient, type Refusal, type ScreenDocument } from '@edgar/contracts';
import { loadScreen, screenQueryOf } from '#web/library/services/screen';

/**
 * Builds a client on a fake edgard that answers one JSON body and records each path asked.
 * @param body The JSON body.
 * @param status The HTTP status.
 * @returns The client and the paths asked.
 */
function fakeClient(body: unknown, status = 200) {
  const asked: string[] = [];
  const send = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    asked.push(`${url.pathname}${url.search}`);
    return Response.json(body, { status });
  };
  const client = createClient({
    origin: 'http://edgard.test',
    fetch: Object.assign(send, { preconnect: fetch.preconnect }),
  });
  return { client, asked };
}

const document: ScreenDocument = {
  title: 'Releases',
  blocks: [
    {
      kind: 'state',
      figure: 'drawer',
      title: 'No releases yet',
      text: 'Deploys show here once a tag goes out.',
    },
  ],
};

describe('loadScreen', () => {
  test('asks the mount for the screen with the page query and draws its document', async () => {
    const { client, asked } = fakeClient({ ok: true, value: document });
    expect(await loadScreen(client, 'kana', 'releases', { page: '2' })).toEqual({
      kind: 'loaded',
      document,
    });
    expect(asked).toEqual(['/v1/x/kana/releases?page=2']);
  });

  test('refuses an address that names no screen without asking edgard', async () => {
    const { client, asked } = fakeClient({ ok: true, value: document });
    const loaded = await loadScreen(client, 'kana', '../settings', {});
    expect(loaded).toMatchObject({ kind: 'refused', refusal: { code: 'not_found' } });
    expect(asked).toEqual([]);
  });

  test('passes the refusal of a person whose role may not open the screen', async () => {
    const refusal: Refusal = { code: 'not_permitted', message: 'Admins only.' };
    const { client } = fakeClient({ ok: false, error: refusal }, 403);
    expect(await loadScreen(client, 'kana', 'releases', {})).toEqual({ kind: 'refused', refusal });
  });

  test('refuses a document the app cannot draw', async () => {
    const { client } = fakeClient({
      ok: true,
      value: { title: 'Releases', blocks: [{ kind: 'video' }] },
    });
    expect(await loadScreen(client, 'kana', 'releases', {})).toMatchObject({
      kind: 'refused',
      refusal: { code: 'unavailable' },
    });
  });
});

describe('screenQueryOf', () => {
  test('keeps the first value of each name and drops the empty ones', () => {
    expect(screenQueryOf({ page: ['2', '3'], fleet: 'prod', gone: undefined })).toEqual({
      page: '2',
      fleet: 'prod',
    });
  });
});
