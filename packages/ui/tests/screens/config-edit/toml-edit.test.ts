import { describe, expect, test } from 'bun:test';
import {
  configCommand,
  editConfig,
  setTomlValue,
  tomlLiteral,
} from '#ui/screens/config-edit/toml-edit';

const FILE = '[workspace]\nname = "Acme"\n\n[budgets]\ndaily = 150\n';

describe('tomlLiteral', () => {
  test('writes numbers and booleans bare and quotes the rest', () => {
    expect(tomlLiteral('150')).toBe('150');
    expect(tomlLiteral('0.8')).toBe('0.8');
    expect(tomlLiteral('true')).toBe('true');
    expect(tomlLiteral('#eng "x"')).toBe('"#eng \\"x\\""');
  });
});

describe('setTomlValue', () => {
  test('replaces a key in its own section only', () => {
    expect(setTomlValue(FILE, 'budgets.daily', '250')).toBe(
      FILE.replace('daily = 150', 'daily = 250'),
    );
  });

  test('adds a missing key after the section’s last line', () => {
    expect(setTomlValue(FILE, 'workspace.time_zone', 'UTC')).toBe(
      '[workspace]\nname = "Acme"\ntime_zone = "UTC"\n\n[budgets]\ndaily = 150\n',
    );
  });

  test('adds a missing section at the end', () => {
    expect(setTomlValue('[a]\nx = 1', 'b.y', '2')).toBe('[a]\nx = 1\n\n[b]\ny = 2');
  });
});

describe('configCommand', () => {
  test('stays on one line when short and breaks before a long value', () => {
    expect(configCommand('budgets.daily', '250')).toBe('edgar config set budgets.daily 250');
    expect(configCommand('workspace.working_hours', 'Mon-Fri 08:30-17:30')).toBe(
      'edgar config set workspace.working_hours \\\n  "Mon-Fri 08:30-17:30"',
    );
  });
});

describe('editConfig', () => {
  test('returns the new file, its diff and the CLI twin together', () => {
    const edit = editConfig(FILE, 'budgets.daily', '250');
    expect(edit.after).toContain('daily = 250');
    expect(
      edit.diff.lines.filter((line) => line.kind !== 'context').map((line) => line.text),
    ).toEqual(['daily = 150', 'daily = 250']);
    expect(edit.command).toBe('edgar config set budgets.daily 250');
  });
});
