import { describe, expect, test } from 'bun:test';
import { namedProject } from '../../src/handlers/target';

describe('namedProject', () => {
  const slugs = ['web', 'api-gateway'];

  test.each([
    ['#web why did the deploy fail?', 'web'],
    ['why did #api-gateway time out', 'api-gateway'],
    ['@edgar what failed in #WEB today', 'web'],
  ])('reads the project a message names with a hash: %s', (text, project) => {
    expect(namedProject(text, slugs)).toBe(project);
  });

  test.each([
    ['no hash at all', 'what failed in web today'],
    ['a project nobody may send to', '#billing what failed'],
    ['a hash inside a word', 'issue#web is open'],
    ['two projects', '#web and #api-gateway both failed'],
    ['a longer word that starts with a project', '#website is down'],
  ])('names no project for %s', (_name, text) => {
    expect(namedProject(text, slugs)).toBeUndefined();
  });
});
