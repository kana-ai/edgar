import { localScope } from '@edgar/access';
import { describe, expect, test } from 'bun:test';
import { seesCosts } from '../../src/handlers/projects';
import { contextOf } from './seed';

describe('seesCosts', () => {
  test('lets only a workspace Admin and the local principal see costs', async () => {
    const roles = ['viewer', 'operator', 'admin'] as const;
    const members = await Promise.all(
      roles.map((role) => contextOf('vic@example.com', { default_role: role })),
    );
    const projectAdmin = await contextOf('vic@example.com', {
      grants: [
        { email: 'vic@example.com', role: 'viewer' },
        { email: 'vic@example.com', project: 'web', role: 'admin' },
      ],
    });
    expect([
      ...members.map((context) => seesCosts(context.scope)),
      seesCosts(projectAdmin.scope),
      seesCosts(localScope()),
    ]).toEqual([false, false, true, false, true]);
  });
});
