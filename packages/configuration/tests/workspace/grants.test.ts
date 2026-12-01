import { describe, expect, test } from 'bun:test';
import { withGrant } from '../../src/workspace/grants';

const content = [
  '[workspace]',
  'name = "acme"',
  '',
  '[[access.grants]]',
  'email = "ada@example.com"',
  'role = "admin"',
  '',
  '[[access.grants]]',
  'email = "bo@example.com"',
  'role = "operator"',
  'project = "web"',
  '',
].join('\n');

describe('withGrant', () => {
  test('changes the role of the workspace grant only, whatever the case of the email', () => {
    expect(withGrant(content, 'Ada@Example.com', 'viewer')).toBe(
      content.replace(
        'email = "ada@example.com"\nrole = "admin"',
        'email = "ada@example.com"\nrole = "viewer"',
      ),
    );
  });

  test('adds a workspace grant for a new email, or for one with only a project grant', () => {
    expect([
      withGrant('[workspace]\nname = "acme"', 'new@example.com', 'operator'),
      withGrant(content, 'bo@example.com', 'admin'),
      withGrant('', 'new@example.com', 'viewer'),
    ]).toEqual([
      '[workspace]\nname = "acme"\n\n[[access.grants]]\nemail = "new@example.com"\nrole = "operator"\n',
      `${content.trimEnd()}\n\n[[access.grants]]\nemail = "bo@example.com"\nrole = "admin"\n`,
      '[[access.grants]]\nemail = "new@example.com"\nrole = "viewer"\n',
    ]);
  });

  test('removes someone by setting every grant of theirs to none, the same again a second time', () => {
    const removed = withGrant(content, 'bo@example.com', 'none');
    expect([removed, withGrant(removed, 'bo@example.com', 'none')]).toEqual([
      `${content.replace('"operator"', '"none"').trimEnd()}\n\n[[access.grants]]\nemail = "bo@example.com"\nrole = "none"\n`,
      `${content.replace('"operator"', '"none"').trimEnd()}\n\n[[access.grants]]\nemail = "bo@example.com"\nrole = "none"\n`,
    ]);
  });

  test('quotes an email so it cannot break out of its string', () => {
    expect(withGrant('', 'a"b@example.com', 'viewer')).toBe(
      '[[access.grants]]\nemail = "a\\"b@example.com"\nrole = "viewer"\n',
    );
  });
});
