import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { ChangePanel, type ConfigChange } from '#ui/screens/config-edit/index';

const change: ConfigChange = {
  key: 'workspace.name',
  value: 'ACME',
  file: 'edgar.toml',
  where: 'General',
  diff: { lines: [], added: 0, removed: 0 },
  command: 'edgar config set workspace.name ACME',
  state: { kind: 'editing' },
};

/**
 * Renders the panel for a change.
 * @param shown The change.
 * @returns Whether Save is disabled.
 */
function saveOff(shown: ConfigChange): boolean {
  const { unmount } = render(
    <ChangePanel
      change={shown}
      onSave={() => undefined}
      onDiscard={() => undefined}
      onFix={() => undefined}
      onClose={() => undefined}
      onCopy={() => undefined}
    />,
  );
  const disabled = screen.getByRole('button', { name: /^Save/ }).hasAttribute('disabled');
  unmount();
  return disabled;
}

describe('ChangePanel', () => {
  test('keeps Save off while the value has a problem', () => {
    expect([saveOff(change), saveOff({ ...change, problem: 'Use lowercase letters.' })]).toEqual([
      false,
      true,
    ]);
  });
});
