import { describe, expect, test } from 'bun:test';
import {
  checkVersion,
  classifyText,
  compareVersions,
  readOnlyOnly,
  vendorExcerpt,
} from '../../src/port/failure';

/** A key in the GitHub token shape, built so no key-shaped literal sits in the file. */
const key = `gh${'p_'}${'A'.repeat(36)}`;

describe('runtime failures', () => {
  test('an unmatched text is unexpected and permanent, keeping the text as the vendor code', () => {
    expect(classifyText('codex', 'turn', [], 'brand new failure')).toMatchObject({
      code: 'error_runtime_unexpected',
      retry: 'permanent',
      progress: 'bad_answer',
      vendorCode: 'brand new failure',
    });
  });

  test('keeps a redacted excerpt of the vendor text in the message, and classifies as before', () => {
    const failure = classifyText(
      'claude-code',
      'turn',
      [],
      `api_error: Internal server error ${key}`,
    );
    expect(failure).toMatchObject({
      code: 'error_runtime_unexpected',
      retry: 'permanent',
      progress: 'bad_answer',
    });
    expect(failure.message).toBe(
      'claude-code failed in a way Edgar does not classify. claude-code said: api_error: Internal server error [redacted]',
    );
  });

  test('a failure with no vendor text keeps the catalog message alone', () => {
    expect(classifyText('codex', 'turn', [], '  \n ').message).toBe(
      'codex failed in a way Edgar does not classify.',
    );
  });

  test('an excerpt redacts before it cuts, folds whitespace, and holds at most 500 characters', () => {
    const long = vendorExcerpt(`${'word '.repeat(97)}${key} ${'tail '.repeat(200)}`) ?? '';
    expect(long).toHaveLength(500);
    expect(long.endsWith('…')).toBe(true);
    expect(long).toContain('[redacted]');
    expect(long).not.toContain('ghp_');
    expect(vendorExcerpt('a\n\n  b\tc')).toBe('a b c');
    expect(vendorExcerpt(' \n')).toBeUndefined();
  });

  test.each([
    ['codex-cli 0.172.0', true],
    ['codex-cli 0.200.1', true],
    ['codex-cli 0.171.9', false],
    ['nothing', false],
  ])('version %p meets 0.172.0: %p', (output, supported) => {
    expect(checkVersion('codex', 'codex', output, '0.172.0').ok).toBe(supported);
  });

  test('an old version names what it found', () => {
    expect(checkVersion('codex', 'codex', 'codex-cli 0.1.0', '0.172.0')).toMatchObject({
      ok: false,
      error: { code: 'error_runtime_version_unsupported', vendorCode: '0.1.0' },
    });
    expect([compareVersions('2.10.0', '2.9.9') > 0, compareVersions('2.1.0', '2.1.0')]).toEqual([
      true,
      0,
    ]);
    expect(readOnlyOnly('codex', 'builder')).toMatchObject({
      code: 'error_runtime_read_only',
      progress: 'not_sent',
    });
  });
});
