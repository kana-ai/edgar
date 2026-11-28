import { describe, expect, test } from 'bun:test';
import { buildSteps, copiesOf, tarballName, targetOf, versionOf } from '../../src/plan/layout';

describe('targetOf', () => {
  test('builds for the Linux machine it runs on', () => {
    expect(targetOf('linux', 'x64')).toEqual({ ok: true, value: 'linux-x64' });
    expect(targetOf('linux', 'arm64')).toEqual({ ok: true, value: 'linux-arm64' });
  });

  test('refuses another platform, whose web server modules would not run on Linux', () => {
    const refused = targetOf('darwin', 'arm64');
    expect(refused.ok ? undefined : refused.error.code).toBe('error_release_platform');
    expect(refused.ok ? '' : refused.error.message).toContain('darwin-arm64');
  });
});

describe('versionOf', () => {
  test('is the commit for a clean checkout and marks a changed one dirty', () => {
    expect(versionOf('1a2b3c4d5e6f\n', '')).toBe('1a2b3c4d5e6f');
    expect(versionOf('1a2b3c4d5e6f\n', ' M README.md\n')).toBe('1a2b3c4d5e6f-dirty');
    expect(tarballName('1a2b3c4', 'linux-x64')).toBe('edgar-1a2b3c4-linux-x64.tgz');
  });
});

describe('buildSteps', () => {
  test('compiles both binaries for the target into bin/, then builds the web app', () => {
    const steps = buildSteps('/repo', '/repo/dist/release/stage', 'linux-x64', '/usr/bin/bun');
    expect(steps.map((step) => step.argv)).toEqual([
      [
        '/usr/bin/bun',
        'build',
        '--compile',
        '--target=bun-linux-x64',
        'apps/cli/src/main.ts',
        '--outfile',
        '/repo/dist/release/stage/bin/edgar',
      ],
      [
        '/usr/bin/bun',
        'build',
        '--compile',
        '--target=bun-linux-x64',
        'apps/edgard/src/main.ts',
        '--outfile',
        '/repo/dist/release/stage/bin/edgard',
      ],
      ['/usr/bin/bun', 'run', 'build'],
    ]);
    expect(steps[2]).toMatchObject({
      cwd: '/repo/apps/web',
      environment: { NEXT_TELEMETRY_DISABLED: '1' },
    });
  });
});

describe('copiesOf', () => {
  test('keeps the standalone layout, with static files and public beside server.js', () => {
    expect(copiesOf('/repo', '/stage')).toEqual([
      { from: '/repo/apps/web/.next/standalone', to: '/stage/web' },
      { from: '/repo/apps/web/.next/static', to: '/stage/web/apps/web/.next/static' },
      { from: '/repo/apps/web/public', to: '/stage/web/apps/web/public', optional: true },
      { from: '/repo/packages/runtime/host', to: '/stage/host' },
      { from: '/repo/skills', to: '/stage/skills' },
    ]);
  });
});
