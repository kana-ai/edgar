import { describe, expect, test } from 'bun:test';
import { changedLeaves } from '../../src/handlers/leaves';

describe('changedLeaves', () => {
  test('lists each changed, added and removed key by its dotted path, and no unchanged one', () => {
    const before = '[workspace]\nname = "acme"\n\n[limits]\nrun_usd = 25\nmonthly_usd = 900\n';
    const after = '[workspace]\nname = "acme"\n\n[limits]\nrun_usd = 40\ndaily_usd = 150\n';
    expect(changedLeaves(before, after)).toEqual([
      { key: 'limits.run_usd', before: '25', after: '40' },
      { key: 'limits.monthly_usd', before: '900', after: null },
      { key: 'limits.daily_usd', before: null, after: '150' },
    ]);
  });

  test('reads an array as one value and a whole file that does not parse as empty', () => {
    expect(
      changedLeaves(
        '[workspace]\nprojects = ["web"]\n',
        '[workspace]\nprojects = ["web", "api"]\n',
      ),
    ).toEqual([{ key: 'workspace.projects', before: '["web"]', after: '["web","api"]' }]);
    expect(changedLeaves('[workspace\n', '[workspace]\nname = "acme"\n')).toEqual([
      { key: 'workspace.name', before: null, after: 'acme' },
    ]);
  });

  test('cuts a long value to 200 characters ending with an ellipsis', () => {
    const [leaf] = changedLeaves('', `[workspace]\ntitle = "${'a'.repeat(500)}"\n`);
    expect([leaf?.after?.length, leaf?.after?.endsWith('…')]).toEqual([200, true]);
  });
});
