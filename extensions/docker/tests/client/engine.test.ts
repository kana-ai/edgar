import { describe, expect, test } from 'bun:test';
import { listContainers, unixFetch } from '../../src/client/engine';
import { engine, fixture } from '../fixtures/engine';

const socket = '/run/edgar/docker.sock';
const signal = new AbortController().signal;

describe('listContainers', () => {
  test('lists the documented answer by name, with the compose service when there is one', async () => {
    const fake = engine({ '/containers/json': [await fixture('containers')] });
    const result = await listContainers(fake.fetch, socket, undefined, signal);
    expect(result).toEqual({
      ok: true,
      value: [
        { id: '8dfafdbc3a40', name: 'boring_feynman', service: 'boring_feynman' },
        { id: '9cd87474be90', name: 'shop-api-1', service: 'api' },
      ],
    });
    expect(fake.paths).toEqual([`/containers/json?filters=${encodeURIComponent('{}')}`]);
  });

  test('asks Docker by name and keeps only exact matches', async () => {
    const fake = engine({ '/containers/json': [await fixture('containers')] });
    const result = await listContainers(fake.fetch, socket, { names: ['shop-api-1'] }, signal);
    expect(result.ok && result.value.map((container) => container.name)).toEqual(['shop-api-1']);
    expect(decodeURIComponent(fake.paths[0] ?? '')).toBe(
      '/containers/json?filters={"name":["shop-api-1"]}',
    );
  });

  test('asks Docker by label', async () => {
    const fake = engine({ '/containers/json': [await fixture('containers')] });
    await listContainers(fake.fetch, socket, { label: 'com.docker.compose.project=shop' }, signal);
    expect(decodeURIComponent(fake.paths[0] ?? '')).toBe(
      '/containers/json?filters={"label":["com.docker.compose.project=shop"]}',
    );
  });

  test.each([
    ['a body that is not JSON', new Response('nope', { status: 200 }), 'error_docker_bad_answer'],
    ['a body of the wrong shape', Response.json([{ Id: 'x' }]), 'error_docker_bad_answer'],
    [
      'a 404',
      Response.json({ message: 'page not found' }, { status: 404 }),
      'error_docker_unexpected',
    ],
    ['a refusal by the proxy', new Response('forbidden', { status: 403 }), 'error_docker_denied'],
  ])('maps %s to %s', async (_case, answer, code) => {
    const fake = engine({ '/containers/json': [answer] });
    expect(await listContainers(fake.fetch, socket, undefined, signal)).toMatchObject({
      ok: false,
      error: { code },
    });
  });

  test('maps a missing socket to unavailable with the installer as fix', async () => {
    const result = await listContainers(
      unixFetch('/nonexistent/edgar/docker.sock'),
      socket,
      undefined,
      signal,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_docker_unavailable', retry: 'temporary' },
    });
  });
});
