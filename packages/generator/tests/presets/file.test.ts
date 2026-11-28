import { describe, expect, test } from 'bun:test';
import { parsePresetFile } from '../../src/presets/file';

const optedIn =
  '[workspace]\nname = "team"\nextensions = ["github", "google-iap"]\n\n[options.google-iap]\ndomains = ["example.com"]\n';

describe('parsePresetFile', () => {
  test('refuses an extension this Edgar does not ship and an http repository', () => {
    const text =
      '[workspace]\nname = "team"\nextensions = ["jira"]\n\n[[projects]]\nname = "api"\nrepositories = ["http://example.com/api"]\n';
    expect(parsePresetFile('team.toml', text)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }, { code: 'error_invalid_value' }],
    });
  });

  test('opts in to google-iap and writes its options into the call', () => {
    expect(parsePresetFile('team.toml', optedIn)).toMatchObject({
      ok: true,
      value: {
        extensions: [{ call: 'github()' }, { call: 'googleIap({"domains":["example.com"]})' }],
      },
    });
  });

  test('reads the skills every agent loads, and refuses a name that is not a skill name', () => {
    const text =
      '[workspace]\nname = "team"\nextensions = ["github"]\n[agents]\nskills = ["team-standards"]\n';
    expect(parsePresetFile('team.toml', text)).toMatchObject({
      ok: true,
      value: { skills: ['team-standards'] },
    });
    const bad =
      '[workspace]\nname = "team"\nextensions = ["github"]\n[agents]\nskills = ["Team Standards"]\n';
    expect(parsePresetFile('team.toml', bad)).toMatchObject({ ok: false });
  });

  test.each([
    ['an unknown key', 'labels = ["x"]', 'error_unknown_key', 'Remove it, or fix its spelling.'],
    [
      'a feeder that polls too often',
      'feeders = [{ mount = "linear", workflow = "card.to-pr", poll_seconds = 5 }]',
      'error_invalid_value',
      'poll at most every 10 seconds; set poll_seconds to 10 or more',
    ],
    ['a ci that is not true or false', 'ci = "no"', 'error_invalid_value', 'boolean'],
    [
      'two checks with one name',
      'checks = [{ name = "unit", run = "a" }, { name = "unit", run = "b" }]',
      'error_invalid_value',
      'give each check its own name; rename or remove the duplicate',
    ],
  ])('refuses %s in a project entry, with its fix', (_case, line, code, words) => {
    const text = `[workspace]\nname = "team"\nextensions = ["github"]\n\n[[projects]]\nname = "api"\nrepositories = ["https://github.com/example/api"]\n${line}\n`;
    const parsed = parsePresetFile('team.toml', text);
    expect(parsed).toMatchObject({ ok: false, error: [{ code }] });
    expect(JSON.stringify(parsed)).toContain(words);
  });

  test('reads an optional default role', () => {
    const text = '[workspace]\nname = "team"\nextensions = ["github"]\ndefault_role = "admin"\n';
    expect(parsePresetFile('team.toml', text)).toMatchObject({
      ok: true,
      value: { defaultRole: 'admin' },
    });
    const owner = '[workspace]\nname = "team"\nextensions = ["github"]\ndefault_role = "owner"\n';
    expect(parsePresetFile('team.toml', owner)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test.each([
    [
      'options the extension refuses',
      '[options.google-iap]\naudience = "x"\n',
      ['github', 'google-iap'],
    ],
    [
      'options for an extension it does not mount',
      '[options.google-iap]\ndomains = ["example.com"]\n',
      ['github'],
    ],
  ])('refuses %s', (_case, options, extensions) => {
    const text = `[workspace]\nname = "team"\nextensions = ${JSON.stringify(extensions)}\n\n${options}`;
    expect(parsePresetFile('team.toml', text)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });
});
