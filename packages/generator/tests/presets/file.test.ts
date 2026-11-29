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
    ['an unknown key', 'colour = "x"', 'error_unknown_key', 'Remove it, or fix its spelling.'],
    [
      'eleven labels',
      `labels = ${JSON.stringify(Array.from({ length: 11 }, (_, index) => `label-${index}`))}`,
      'error_invalid_value',
      'name at most 10 labels',
    ],
    ['an empty label', 'labels = [""]', 'error_invalid_value', 'give each label a name'],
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

  test('carries a project labels to each of its repositories, and none when unset', () => {
    const text = [
      '[workspace]\nname = "team"\nextensions = ["github"]',
      '[[projects]]\nname = "api"',
      'repositories = ["https://github.com/example/api", "https://github.com/example/web"]',
      'labels = ["agent-authored", "needs-review"]',
      '[[projects]]\nname = "docs"\nrepositories = ["https://github.com/example/docs"]\n',
    ].join('\n');
    const labels = ['agent-authored', 'needs-review'];
    const parsed = parsePresetFile('team.toml', text);
    expect(parsed).toMatchObject({
      ok: true,
      value: {
        projects: [
          {
            repositories: [
              { url: 'https://github.com/example/api', labels },
              { url: 'https://github.com/example/web', labels },
            ],
          },
          { repositories: [{ url: 'https://github.com/example/docs' }] },
        ],
      },
    });
    const docs = parsed.ok ? parsed.value.projects[1]?.repositories[0] : undefined;
    expect(docs).toEqual({ url: 'https://github.com/example/docs' });
  });

  test('reads an optional default role', () => {
    const text = '[workspace]\nname = "team"\nextensions = ["github"]\ndefault_role = "admin"\n';
    expect(parsePresetFile('team.toml', text)).toMatchObject({
      ok: true,
      value: { access: { default_role: 'admin', grants: [] } },
    });
    const owner = '[workspace]\nname = "team"\nextensions = ["github"]\ndefault_role = "owner"\n';
    expect(parsePresetFile('team.toml', owner)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('reads [access], [workers], [limits], [routing] and project aliases as edgar.toml holds them', () => {
    const text = [
      '[workspace]\nname = "team"\nextensions = ["github", "linear"]\n',
      '[access]\ndefault_role = "none"',
      '[[access.grants]]\nemail = "Lead@Example.com"\nrole = "admin"',
      '[workers]\nslots = 4\n[limits]\nmax_attempts = 10\n[routing]\ndefault_project = "api"',
      '[[projects]]\nname = "api"\nrepositories = ["https://github.com/example/api"]',
      'feeders = [{ mount = "linear", workflow = "card.to-pr" }]',
      '[projects.routing]\naliases = ["public-api"]',
      '[[projects]]\nname = "web"\nrepositories = ["https://github.com/example/web"]',
      'feeders = [{ mount = "linear", workflow = "card.to-pr" }]\n',
    ].join('\n');
    expect(parsePresetFile('team.toml', text)).toMatchObject({
      ok: true,
      value: {
        access: { default_role: 'none', grants: [{ email: 'lead@example.com', role: 'admin' }] },
        workers: { processes: 'auto', slots: 4 },
        limits: { max_attempts: 10, prs_per_day: 40 },
        routing: { default_project: 'api' },
        projects: [{ name: 'api', routing: { aliases: ['public-api'] } }, { name: 'web' }],
      },
    });
  });

  test.each([
    [
      'a default role set twice',
      '[workspace]\nname = "team"\nextensions = ["github"]\ndefault_role = "viewer"\n[access]\ndefault_role = "admin"\n',
      'error_invalid_value',
    ],
    [
      'a limit over its ceiling',
      '[workspace]\nname = "team"\nextensions = ["github", "linear"]\n[limits]\nprs_per_hour = 5000\n',
      'error_invalid_value',
    ],
    [
      'too many worker slots',
      '[workspace]\nname = "team"\nextensions = ["github", "linear"]\n[workers]\nslots = 64\n',
      'error_invalid_value',
    ],
    [
      'a grant with no email',
      '[workspace]\nname = "team"\nextensions = ["github", "linear"]\n[[access.grants]]\nrole = "admin"\n',
      'error_invalid_value',
    ],
    [
      'an unknown key in [routing]',
      '[workspace]\nname = "team"\nextensions = ["github", "linear"]\n[routing]\nfallback = "api"\n',
      'error_unknown_key',
    ],
  ])('refuses %s', (_case, text, code) => {
    expect(parsePresetFile('team.toml', text)).toMatchObject({ ok: false, error: [{ code }] });
  });

  test.each([
    ['two projects on one mount with no [routing]', '', '', 'error_routing_missing'],
    [
      'a default project that is not listed',
      '[routing]\ndefault_project = "docs"\n',
      '',
      'error_routing_project_unknown',
    ],
    [
      'an alias another project is named',
      '[routing]\n',
      '[projects.routing]\naliases = ["web"]\n',
      'error_routing_alias_duplicate',
    ],
  ])(
    'checks routing across projects as a workspace does: refuses %s',
    (_case, routing, aliases, code) => {
      const project = (name: string, extra: string) =>
        `[[projects]]\nname = "${name}"\nrepositories = ["https://github.com/example/${name}"]\nfeeders = [{ mount = "linear", workflow = "card.to-pr" }]\n${extra}`;
      const text = `[workspace]\nname = "team"\nextensions = ["github", "linear"]\n${routing}${project('api', aliases)}${project('web', '')}`;
      expect(parsePresetFile('team.toml', text)).toMatchObject({ ok: false, error: [{ code }] });
    },
  );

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
