import { defineExtension, err, memberId, ok, problem, type Authentication } from '@edgar/core';
import { routes, type OutputOf } from '@edgar/contracts';
import { runDoctor, type DoctorReport } from '@edgar/doctor';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { AuditEntry } from '@edgar/engine';
import type { KeepAudit } from '../../src/handlers/audit';
import { createDoctor } from '../../src/handlers/doctor';
import { createExtensions } from '../../src/handlers/extensions';
import {
  createSettings,
  createSettingsChange,
  createSettingsPreview,
  diffText,
  writeSettings,
} from '../../src/handlers/settings';
import { errors } from '../../src/error';
import { answerRoute, type PipelineOptions } from '../../src/http/pipeline';
import { contextOf } from './seed';

const folders: string[] = [];
const saved = '[workspace]\nname = "demo"\n';
const renamed = '[workspace]\nname = "renamed"\n';
const code =
  "import { defineConfiguration } from '@edgar/core';\n\nexport default defineConfiguration({ extensions: [] });\n";
const report: DoctorReport = {
  root: '/srv/edgar',
  ok: true,
  checks: [
    { name: 'workspace', status: 'pass', detail: 'edgar.toml loads' },
    { name: 'environment', status: 'skip', detail: 'EDGAR_SOCKET not set' },
  ],
};
const wireReport: OutputOf<'settings'>['report'] = {
  ok: true,
  checks: [
    { name: 'workspace', status: 'pass', detail: 'edgar.toml loads' },
    { name: 'environment', status: 'skip', detail: 'EDGAR_SOCKET not set' },
  ],
};
const none = { variables: [], environment: {} };
const admin = await contextOf('ada@example.com', { default_role: 'admin' });

/** A keeper of the audit log that keeps everything. */
const kept: KeepAudit = async () => ok(undefined);

afterAll(async () => {
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

/**
 * Makes a workspace folder holding an edgar.toml.
 * @param content The edgar.toml text.
 * @returns The folder.
 */
async function workspaceWith(content: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'edgar-settings-'));
  folders.push(root);
  await writeFile(join(root, 'edgar.toml'), content);
  return root;
}

/**
 * Hashes a text the way a change names its base.
 * @param text The text.
 * @returns The hex SHA-256.
 */
function hashOf(text: string): string {
  return new Bun.CryptoHasher('sha256').update(text).digest('hex');
}

describe('settings', () => {
  test('answers edgar.toml with its hash and the doctor report, a skipped check as skipped', async () => {
    const root = await workspaceWith(saved);
    const answer = await createSettings({
      root,
      runDoctor: async () => report,
      release: '2.14.0',
      ...none,
    })({}, admin);
    expect(answer.ok ? routes.settings.output.parse(answer.value) : answer).toEqual({
      deployment: { release: '2.14.0' },
      files: [{ file: 'edgar.toml', sha256: hashOf(saved), content: saved }],
      variables: [],
      report: wireReport,
    });
  });

  test('names each declared variable once, sorted, with whether it is set, and never its value', async () => {
    const root = await workspaceWith(saved);
    const sentinel = 'sentinel-value-5f3a9c';
    const answer = await createSettings({
      root,
      runDoctor: async () => report,
      release: '2.14.0',
      variables: ['EDGAR_DATABASE_URL', 'ANTHROPIC_API_KEY', 'EDGAR_DATABASE_URL', 'SLACK_TOKEN'],
      environment: { EDGAR_DATABASE_URL: sentinel, SLACK_TOKEN: '', OTHER: sentinel },
    })({}, admin);
    const parsed = answer.ok ? routes.settings.output.parse(answer.value) : answer;
    expect([
      JSON.stringify(parsed).includes(sentinel),
      'variables' in parsed && parsed.variables,
    ]).toEqual([
      false,
      [
        { name: 'ANTHROPIC_API_KEY', set: false },
        { name: 'EDGAR_DATABASE_URL', set: true },
        { name: 'SLACK_TOKEN', set: false },
      ],
    ]);
  });

  test('answers the release and the public address this deployment runs with', async () => {
    const root = await workspaceWith(saved);
    const answer = await createSettings({
      root,
      runDoctor: async () => report,
      release: '2.14.0',
      publicAddress: 'https://edgar.example.com',
      ...none,
    })({}, admin);
    expect(answer.ok ? routes.settings.output.parse(answer.value).deployment : answer).toEqual({
      release: '2.14.0',
      publicAddress: 'https://edgar.example.com',
    });
  });

  test('answers edgar.config.ts beside edgar.toml, and never .env', async () => {
    const root = await workspaceWith(saved);
    await writeFile(join(root, 'edgar.config.ts'), code);
    await writeFile(join(root, '.env'), 'EXAMPLE_TOKEN=canary-0c1d\n', { mode: 0o600 });
    const answer = await createSettings({
      root,
      runDoctor: async () => report,
      release: '2.14.0',
      ...none,
    })({}, admin);
    expect(answer.ok ? routes.settings.output.parse(answer.value).files : answer).toEqual([
      { file: 'edgar.toml', sha256: hashOf(saved), content: saved },
      { file: 'edgar.config.ts', sha256: hashOf(code), content: code },
    ]);
  });

  test('leaves out an edgar.config.ts that links outside the workspace root', async () => {
    const [root, outside] = [await workspaceWith(saved), await workspaceWith(code)];
    await writeFile(join(outside, 'edgar.config.ts'), code);
    await symlink(join(outside, 'edgar.config.ts'), join(root, 'edgar.config.ts'));
    const answer = await createSettings({
      root,
      runDoctor: async () => report,
      release: '2.14.0',
      ...none,
    })({}, admin);
    expect(answer.ok ? answer.value.files.map((file) => file.file) : answer).toEqual([
      'edgar.toml',
    ]);
  });
});

describe('settingsPreview', () => {
  test('answers the diff and passes a change that parses, writing nothing', async () => {
    const root = await workspaceWith(saved);
    const preview = createSettingsPreview({ root });
    const input = { file: 'edgar.toml', baseSha256: hashOf(saved), content: renamed } as const;
    expect(await preview(input, admin)).toEqual({
      ok: true,
      value: {
        diff: '--- a/edgar.toml\n+++ b/edgar.toml\n@@ -1,3 +1,3 @@\n [workspace]\n-name = "demo"\n+name = "renamed"\n ',
        report: {
          ok: true,
          checks: [
            { name: 'edgar.toml', status: 'pass', detail: 'edgar.toml matches the schema.' },
          ],
        },
      },
    });
    expect(await Bun.file(join(root, 'edgar.toml')).text()).toBe(saved);
  });

  test('answers the problems a parse raises', async () => {
    const root = await workspaceWith(saved);
    const content = '[workspace]\nname = "Demo"\ncolour = "red"\n';
    const answer = await createSettingsPreview({ root })(
      { file: 'edgar.toml', baseSha256: hashOf(saved), content },
      admin,
    );
    expect(answer.ok ? answer.value.report : answer).toEqual({
      ok: false,
      checks: [
        {
          name: 'edgar.toml',
          status: 'fail',
          detail:
            'edgar.toml: workspace.name: use lowercase letters, digits and dashes, starting with a letter or digit',
          fix: 'Change workspace.name in edgar.toml.',
          code: 'error_invalid_value',
        },
        {
          name: 'edgar.toml',
          status: 'fail',
          detail: 'edgar.toml: unknown key "colour" in workspace',
          fix: 'Remove it, or fix its spelling. Edgar refuses keys it does not know.',
          code: 'error_unknown_key',
        },
      ],
    });
  });

  test.each([
    ['a stale hash', 'edgar.toml', hashOf('older'), 'error_settings_stale'],
    ['edgar.config.ts', 'edgar.config.ts', hashOf(saved), 'error_settings_file_refused'],
  ] as const)('refuses %s', async (_case, file, baseSha256, code) => {
    const root = await workspaceWith(saved);
    const input = { file, baseSha256, content: renamed };
    expect([
      await createSettingsPreview({ root })(input, admin),
      await createSettingsChange({ root, runDoctor: async () => report, keepAudit: kept })(
        input,
        admin,
      ),
    ]).toMatchObject([
      { ok: false, error: { code } },
      { ok: false, error: { code } },
    ]);
    expect(await Bun.file(join(root, 'edgar.toml')).text()).toBe(saved);
  });
});

describe('settingsChange', () => {
  test('writes a change that parses in place, leaves no temporary file, and says a restart applies it', async () => {
    const root = await workspaceWith(saved);
    const change = createSettingsChange({ root, runDoctor: async () => report, keepAudit: kept });
    const answer = await change(
      { file: 'edgar.toml', baseSha256: hashOf(saved), content: renamed },
      admin,
    );
    expect(answer.ok ? routes.settingsChange.output.parse(answer.value) : answer).toEqual({
      outcome: 'applied',
      report: {
        ok: true,
        checks: [
          ...wireReport.checks,
          {
            name: 'restart',
            status: 'warn',
            detail:
              'edgard read edgar.toml when it started, so it uses this change after a restart.',
            fix: 'Restart the edgard service.',
          },
        ],
      },
    });
    expect(await Bun.file(join(root, 'edgar.toml')).text()).toBe(renamed);
    expect(await readdir(root)).toEqual(['edgar.toml']);
  });

  test('keeps one entry in the audit log per setting it changed, by who changed it, with the value before and after', async () => {
    const before = '[workspace]\nname = "demo"\n\n[limits]\nrun_usd = 25\n';
    const after = '[workspace]\nname = "demo"\n\n[limits]\nrun_usd = 40\ndaily_usd = 150\n';
    const root = await workspaceWith(before);
    const entries: AuditEntry[] = [];
    const keepAudit: KeepAudit = async (batch) => {
      entries.push(...batch);
      return ok(undefined);
    };
    const answer = await createSettingsChange({ root, runDoctor: async () => report, keepAudit })(
      { file: 'edgar.toml', baseSha256: hashOf(before), content: after },
      admin,
    );
    expect(answer.ok).toBe(true);
    const actor = memberId.parse('0195f0a0-0000-7000-8000-000000000001');
    expect(entries).toEqual([
      {
        actor,
        action: 'setting.changed',
        target: 'limits.run_usd',
        detail: { before: '25', after: '40' },
      },
      {
        actor,
        action: 'setting.changed',
        target: 'limits.daily_usd',
        detail: { before: null, after: '150' },
      },
    ]);
  });

  test('refuses a change the audit log cannot keep, and leaves the file as it was', async () => {
    const root = await workspaceWith(saved);
    const keepAudit: KeepAudit = async () =>
      err(problem(errors, 'error_settings_unwritable', { reason: 'database down' }));
    const answer = await createSettingsChange({ root, runDoctor: async () => report, keepAudit })(
      { file: 'edgar.toml', baseSha256: hashOf(saved), content: renamed },
      admin,
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_settings_unwritable' } });
    expect(await Bun.file(join(root, 'edgar.toml')).text()).toBe(saved);
    expect(await readdir(root)).toEqual(['edgar.toml']);
  });

  test('the audit entry exists when the write fails half way', async () => {
    const root = await workspaceWith(saved);
    const entries: AuditEntry[] = [];
    const keepAudit: KeepAudit = async (batch) => {
      entries.push(...batch);
      await rm(join(root, 'edgar.toml'));
      await mkdir(join(root, 'edgar.toml', 'blocked'), { recursive: true });
      return ok(undefined);
    };
    const answer = await createSettingsChange({ root, runDoctor: async () => report, keepAudit })(
      { file: 'edgar.toml', baseSha256: hashOf(saved), content: renamed },
      admin,
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_settings_unwritable' } });
    expect(entries.map((entry) => entry.action)).toEqual(['setting.changed']);
  });

  test('refuses a change while another writer holds the lock, and leaves its lock alone', async () => {
    const root = await workspaceWith(saved);
    await writeFile(join(root, 'edgar.toml.lock'), '');
    const answer = await createSettingsChange({
      root,
      runDoctor: async () => report,
      keepAudit: kept,
    })({ file: 'edgar.toml', baseSha256: hashOf(saved), content: renamed }, admin);
    expect(answer).toEqual({
      ok: false,
      error: {
        code: 'error_settings_busy',
        kind: 'conflict',
        message: 'Another change to edgar.toml is being saved right now.',
        fix: 'Wait a moment, read the settings again, and make the change on the current file.',
      },
    });
    expect([await Bun.file(join(root, 'edgar.toml')).text(), (await readdir(root)).sort()]).toEqual(
      [saved, ['edgar.toml', 'edgar.toml.lock']],
    );
  });

  test('takes over a lock older than 30 seconds, writes, and removes the lock', async () => {
    const root = await workspaceWith(saved);
    const lock = join(root, 'edgar.toml.lock');
    await writeFile(lock, '');
    const old = new Date(Date.now() - 31_000);
    await utimes(lock, old, old);
    const answer = await createSettingsChange({
      root,
      runDoctor: async () => report,
      keepAudit: kept,
    })({ file: 'edgar.toml', baseSha256: hashOf(saved), content: renamed }, admin);
    expect([
      answer.ok,
      await Bun.file(join(root, 'edgar.toml')).text(),
      await readdir(root),
    ]).toEqual([true, renamed, ['edgar.toml']]);
  });

  test('lets one of two changes from the same file through and refuses the other', async () => {
    const root = await workspaceWith(saved);
    const change = createSettingsChange({ root, runDoctor: async () => report, keepAudit: kept });
    const contents = [renamed, '[workspace]\nname = "other"\n'];
    const answers = await Promise.all(
      contents.map((content) =>
        change({ file: 'edgar.toml', baseSha256: hashOf(saved), content }, admin),
      ),
    );
    const written = contents.filter((_content, index) => answers[index]?.ok === true);
    const file = await Bun.file(join(root, 'edgar.toml')).text();
    expect({ written, entries: await readdir(root) }).toEqual({
      written: [file],
      entries: ['edgar.toml'],
    });
  });

  test('refuses a change that does not parse as config_invalid and writes nothing', async () => {
    const root = await workspaceWith(saved);
    const answer = await createSettingsChange({
      root,
      runDoctor: async () => report,
      keepAudit: kept,
    })({ file: 'edgar.toml', baseSha256: hashOf(saved), content: '[workspace]\n' }, admin);
    expect(answer).toEqual({
      ok: false,
      error: {
        code: 'error_settings_invalid',
        kind: 'rejected',
        message:
          'edgar.toml would not load, so nothing was written: edgar.toml: workspace.name: Invalid input: expected string, received undefined',
        fix: 'Fix the problem, preview the change, then save it again.',
      },
    });
    expect(await Bun.file(join(root, 'edgar.toml')).text()).toBe(saved);
  });

  test('is refused to a viewer before the handler runs', async () => {
    const root = await workspaceWith(saved);
    const viewer = await contextOf('vic@example.com', { default_role: 'viewer' });
    const handlers = {
      settings: createSettings({ root, runDoctor: async () => report, release: '2.14.0', ...none }),
      settingsPreview: createSettingsPreview({ root }),
      settingsChange: createSettingsChange({
        root,
        runDoctor: async () => report,
        keepAudit: kept,
      }),
    };
    const options: PipelineOptions = {
      access: {
        authentications: [],
        members: async () =>
          ok({
            id: memberId.parse('0195f0a0-0000-7000-8000-000000000001'),
            roles: { workspace: 'viewer', projects: new Map() },
          }),
        refused: () => undefined,
      },
      handlers,
      limits: {
        failures: { check: () => ({ ok: true }), take: () => ({ ok: true }) },
        member: { check: () => ({ ok: true }), take: () => ({ ok: true }) },
      },
      log: { log: () => undefined },
      maxBodyBytes: 1024,
    };
    const input = { file: 'edgar.toml', baseSha256: hashOf(saved), content: renamed };
    const answers = await Promise.all([
      answerRoute('settings', {}, viewer, options),
      answerRoute('settingsPreview', input, viewer, options),
      answerRoute('settingsChange', input, viewer, options),
    ]);
    expect(answers.map((answer) => [answer.status, answer.body.ok])).toEqual([
      [403, false],
      [403, false],
      [403, false],
    ]);
    expect(await Bun.file(join(root, 'edgar.toml')).text()).toBe(saved);
  });
});

describe('writeSettings', () => {
  test('removes its temporary file when the move into place fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-settings-'));
    folders.push(root);
    await mkdir(join(root, 'edgar.toml'));
    const written = await writeSettings(root, renamed);
    expect([written.ok ? written : written.error.code, await readdir(root)]).toEqual([
      'error_settings_unwritable',
      ['edgar.toml'],
    ]);
  });
});

describe('diffText', () => {
  test('answers nothing for the same text, and one hunk with three lines of context', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n');
    const after = ['a', 'b', 'c', 'd', 'E', 'f', 'g', 'h', 'i'].join('\n');
    expect([diffText(before, before), diffText(before, after)]).toEqual([
      '',
      [
        '--- a/edgar.toml',
        '+++ b/edgar.toml',
        '@@ -2,7 +2,8 @@',
        ' b',
        ' c',
        ' d',
        '-e',
        '+E',
        ' f',
        ' g',
        ' h',
        '+i',
      ].join('\n'),
    ]);
  });
});

describe('secrets', () => {
  test('never answer a variable value in settings, a preview, a change, the doctor or the extensions', async () => {
    const canary = 'canary-5f1e9a7c3b2d';
    const root = await workspaceWith(saved);
    await writeFile(join(root, '.env'), `EXAMPLE_TOKEN=${canary}\n`, { mode: 0o600 });
    const accepting: Authentication = async () => ok({ subject: 's', email: 'ada@example.com' });
    const example = defineExtension({
      name: 'example',
      version: '1.0.0',
      options: z.strictObject({}).default({}),
      environment: z.object({ EXAMPLE_TOKEN: z.string().min(1) }),
      authentication: () => accepting,
    });
    const mount = example();
    const environment = {
      EDGAR_TOKEN: canary,
      EDGAR_PORT: canary,
      EDGAR_DATABASE_URL: `postgres://edgar:${canary}@127.0.0.1:1/edgar`,
      EDGAR_APPLICATION_DATABASE_URL: `postgres://edgar_application:${canary}@127.0.0.1:1/edgar`,
    };
    const loaded = {
      found: true,
      extensions: [
        {
          mountId: 'example',
          name: 'example',
          version: '1.0.0',
          options: {},
          variables: ['EXAMPLE_TOKEN'],
        },
      ],
      mounts: [mount],
    };
    const doctor = () =>
      runDoctor(root, environment, () => undefined, {
        loadConfiguration: async () => ok(loaded),
        inspect: async () => ok({ majorVersion: 18, extensions: [] }),
      });
    const input = { file: 'edgar.toml', baseSha256: hashOf(saved), content: renamed } as const;
    const answers = [
      await createSettings({ root, runDoctor: doctor, release: '2.14.0', ...none })({}, admin),
      await createSettingsPreview({ root })(input, admin),
      await createDoctor({ runDoctor: doctor })({ limit: 50 }, admin),
      await createExtensions({ mounts: [mount], runDoctor: doctor })({ limit: 50 }, admin),
      await createSettingsChange({ root, runDoctor: doctor, keepAudit: kept })(input, admin),
    ];
    expect(answers.map((answer) => answer.ok)).toEqual([true, true, true, true, true]);
    expect(JSON.stringify(answers)).not.toContain(canary);
    expect(JSON.stringify(answers)).toContain('EXAMPLE_TOKEN set, from the');
    expect(answers[3]?.ok ? answers[3].value : answers[3]).toMatchObject({
      mounts: [{ mountId: 'example', variables: [{ name: 'EXAMPLE_TOKEN', set: true }] }],
    });
  });
});
