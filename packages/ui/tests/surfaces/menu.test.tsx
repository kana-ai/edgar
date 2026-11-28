import { describe, expect, test } from 'bun:test';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Menu } from '#ui/surfaces/index';

describe('Menu', () => {
  test('items show their stage, title, recommendation and description, and pick on click', async () => {
    const picked: string[] = [];
    render(
      <Menu.Root defaultOpen>
        <Menu.Trigger>Retry from a stage</Menu.Trigger>
        <Menu.Popup>
          <Menu.Item
            lead={5}
            title="Retry from Checks"
            recommended
            description="Keeps the code; runs the checks again"
            onClick={() => {
              picked.push('checks');
            }}
          />
          <Menu.Item lead={4} title="Retry from Review" />
        </Menu.Popup>
      </Menu.Root>,
    );
    /* The positioner measures after mount. */
    await act(async () => undefined);
    const item = screen.getByRole('menuitem', { name: /Retry from Checks/ });
    expect(item).toHaveTextContent('5');
    expect(item).toHaveTextContent('Recommended');
    expect(item).toHaveTextContent('Keeps the code; runs the checks again');
    expect(screen.getByRole('menuitem', { name: /Retry from Review/ })).not.toHaveTextContent(
      'Recommended',
    );
    fireEvent.click(item);
    expect(picked).toEqual(['checks']);
  });

  test('a radio group under a label checks the current choice and a pick calls back', async () => {
    const picked: string[] = [];
    render(
      <Menu.Root defaultOpen>
        <Menu.Trigger>Account</Menu.Trigger>
        <Menu.Popup>
          <Menu.Item title="Settings" />
          <Menu.Separator />
          <Menu.Group>
            <Menu.Label>Appearance</Menu.Label>
            <Menu.RadioGroup value="light">
              {['light', 'dark'].map((value) => (
                <Menu.RadioItem
                  key={value}
                  value={value}
                  title={value === 'light' ? 'Light' : 'Dark'}
                  onClick={() => {
                    picked.push(value);
                  }}
                />
              ))}
            </Menu.RadioGroup>
          </Menu.Group>
        </Menu.Popup>
      </Menu.Root>,
    );
    await act(async () => undefined);
    const group = screen.getByRole('group', { name: 'Appearance' });
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(within(group).getByRole('menuitemradio', { name: 'Light' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    const dark = within(group).getByRole('menuitemradio', { name: 'Dark' });
    expect(dark).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(dark);
    expect(picked).toEqual(['dark']);
  });
});
