import { describe, expect, test } from 'bun:test';
import { listContainers, unixFetch } from '../../src/client/engine';
import { engine, fixture } from '../fixtures/engine';

const socket = '/run/edgar/docker.sock';
const signal = new AbortController().signal;

describe('listContainers', () => {
  test('lists the documented answer by name, with the compose service and the image commit when there are some', async () => {
    const fake = engine({ '/containers/json': [await fixture('containers')] });
    const result = await listContainers(fake.fetch, socket, undefined, signal);
    expect(result).toEqual({
      ok: true,
      value: [
        { id: '8dfafdbc3a40', name: 'boring_feynman', service: 'boring_feynman' },
        {
          id: '9cd87474be90',
          name: 'shop-api-1',
          service: 'api',
          commit: '3f2a9c1e5b7d4086a1c2e3f4b5a69788796a5b4c',
        },
      ],
    });
    expect(fake.paths).toEqual([`/containers/json?filters=${encodeURIComponent('{}')}`]);
  });

  test.each([
    ['a short commit', '3f2a9c1'],
    ['a commit in capitals', '3F2A9C1E5B7D4086A1C2E3F4B5A69788796A5B4C'],
    ['a tag', 'v1.4.2'],
  ])('leaves out the commit of an image revision that is %s', async (_case, revision) => {
    const fake = engine({
      '/containers/json': [
        Response.json([
          {
            Id: '9cd87474be90a3c5',
            Names: ['/shop-api-1'],
            Labels: { 'org.opencontainers.image.revision': revision },
          },
        ]),
      ],
    });
    const result = await listContainers(fake.fetch, socket, undefined, signal);
    expect(result).toEqual({
      ok: true,
      value: [{ id: '9cd87474be90', name: 'shop-api-1', service: 'shop-api-1' }],
    });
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
