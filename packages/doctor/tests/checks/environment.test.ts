import { WorkspaceFile, type LoadedExtension, type Workspace } from '@edgar/configuration';
import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkEnvironment } from '../../src/checks/environment';

const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};

const github: LoadedExtension = {
  mountId: 'oss',
  name: 'github',
  version: '0.1.0',
  options: {},
  variables: ['OSS_GITHUB_TOKEN'],
};

/**
 * Makes a workspace folder whose .env holds the given text, with the given mode.
 * @param text The .env text.
 * @param mode The file mode.
 * @returns The folder.
 */
async function folderWith(text: string, mode: number): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'edgar-environment-'));
  folders.push(root);
  await Bun.write(join(root, '.env'), text);
  await chmod(join(root, '.env'), mode);
  return root;
}

describe('checkEnvironment', () => {
  test('gives one row per variable read, with its state and source, never its value', async () => {
    const canary = 'token-canary-value';
    const root = await folderWith(`OSS_GITHUB_TOKEN=${canary}\nEDGAR_PORT=99999\n`, 0o600);
    const checks = await checkEnvironment(root, workspace, [github], {
      EDGAR_URL: 'https://edgar.example.com',
    });
    const row = (variable: string) =>
      checks.find((check) => check.detail.startsWith(`${variable} `));
    expect([
      row('OSS_GITHUB_TOKEN')?.status,
      row('EDGAR_URL')?.status,
      row('EDGAR_SOCKET')?.status,
      row('EDGAR_DATABASE_URL')?.status,
    ]).toEqual(['pass', 'pass', 'skip', 'skip']);
    expect(row('OSS_GITHUB_TOKEN')?.detail).toContain('.env');
    expect(row('EDGAR_URL')?.detail).toContain('process');
    expect(checks.find((check) => check.status === 'fail')?.code).toBe(
      'error_environment_variable_invalid',
    );
    expect(JSON.stringify(checks)).not.toContain(canary);
  });

  test('names on each row the variable it is about', async () => {
    const root = await folderWith('OSS_GITHUB_TOKEN=x\nEDGAR_PORT=99999\n', 0o600);
    const checks = await checkEnvironment(root, workspace, [github], {});
    expect(
      checks
        .filter((check) => check.variable === 'OSS_GITHUB_TOKEN' || check.variable === 'EDGAR_PORT')
        .map((check) => [check.variable, check.status]),
    ).toEqual([
      ['EDGAR_PORT', 'fail'],
      ['OSS_GITHUB_TOKEN', 'pass'],
    ]);
    expect(
      checks.filter((check) => check.variable === undefined).map((check) => check.name),
    ).toEqual([]);
  });

  test('warns when the .env file is open to the group or others', async () => {
    const root = await folderWith('OSS_GITHUB_TOKEN=x\n', 0o640);
    const checks = await checkEnvironment(root, workspace, [github], {});
    expect(checks.filter((check) => check.status === 'warn').map((check) => check.code)).toEqual([
      'error_environment_file_shared',
    ]);
  });

  test('warns about .env variables nothing reads, ignoring Edgar names and the database variables', async () => {
    const text = 'STRAY_TOKEN=x\nEDGAR_DATABASE_URL=y\nEDGAR_GIT_TOKEN=z\nOSS_GITHUB_TOKEN=w\n';
    const root = await folderWith(text, 0o600);
    const checks = await checkEnvironment(root, workspace, [github], {});
    const unread = checks.filter((check) => check.code === 'error_environment_unread');
    expect(unread.map((check) => check.status)).toEqual(['warn']);
    expect(unread[0]?.detail).toContain('STRAY_TOKEN');
    expect(unread[0]?.detail).not.toMatch(/EDGAR_|OSS_/);
  });

  test('fails when the .env file cannot be read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-environment-'));
    folders.push(root);
    await mkdir(join(root, '.env'));
    const checks = await checkEnvironment(root, workspace, [github], {});
    expect(checks.map((check) => [check.status, check.code])).toEqual([
      ['fail', 'error_environment_file_unreadable'],
    ]);
  });

  test('reads no file when the workspace has no .env', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-environment-'));
    folders.push(root);
    const checks = await checkEnvironment(root, undefined, [], {});
    expect(checks.some((check) => check.status === 'warn' || check.status === 'fail')).toBe(false);
  });
});
