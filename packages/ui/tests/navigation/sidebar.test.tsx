import { describe, expect, mock, test } from 'bun:test';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  Analytics01Icon,
  BubbleChatIcon,
  Home01Icon,
  PlayListIcon,
  Settings01Icon,
} from '#ui/icon/index';
import { type NavGroup, Sidebar, type Theme } from '#ui/navigation/index';

const GROUPS = [
  {
    label: 'Main',
    hideLabel: true,
    items: [
      {
        id: 'home',
        label: 'Home',
        href: '/',
        icon: Home01Icon,
        count: { value: 4, meaning: 'waiting on you' },
      },
      { id: 'runs', label: 'Runs', href: '/runs', icon: PlayListIcon },
      { id: 'chat', label: 'Chat', href: '/chat', icon: BubbleChatIcon },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { id: 'usage', label: 'Usage', href: '/usage', icon: Analytics01Icon },
      { id: 'settings', label: 'Settings', href: '/settings', icon: Settings01Icon },
    ],
  },
  {
    label: 'Release notes',
    items: [{ id: 'ext:notes', label: 'Drafts', href: '/x/notes', icon: Settings01Icon }],
  },
] as const satisfies readonly NavGroup[];

const renderSidebar = (
  overrides: {
    onSearch?: () => void;
    onSettings?: () => void;
    onTheme?: (theme: Theme) => void;
    onCollapse?: () => void;
    theme?: Theme;
  } = {},
) =>
  render(
    <Sidebar
      groups={GROUPS}
      current="runs"
      homeHref="/"
      accountName="Ada Park"
      theme={overrides.theme ?? 'system'}
      onSearch={overrides.onSearch ?? (() => {})}
      onSettings={overrides.onSettings ?? (() => {})}
      onTheme={overrides.onTheme ?? (() => {})}
      onCollapse={overrides.onCollapse}
    />,
  );

describe('Sidebar', () => {
  test('only the current item is marked as the page', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /^Home/ })).not.toHaveAttribute('aria-current');
  });

  test('a count is read with its meaning, not as a bare number', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: /^Home\s*4 waiting on you$/ })).toBeInTheDocument();
  });

  test('an extension group shows its items under the extension name', () => {
    renderSidebar();
    const group = screen.getByRole('navigation', { name: 'Release notes' });
    expect(within(group).getByRole('link', { name: 'Drafts' })).toHaveAttribute('href', '/x/notes');
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  test('search and collapse call back', () => {
    let searches = 0;
    let collapses = 0;
    renderSidebar({
      onSearch: () => {
        searches += 1;
      },
      onCollapse: () => {
        collapses += 1;
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Search/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect([searches, collapses]).toEqual([1, 1]);
  });

  test('the account menu checks the current theme, picks another and opens Settings', async () => {
    const themes: Theme[] = [];
    let settings = 0;
    renderSidebar({
      theme: 'light',
      onTheme: (theme) => {
        themes.push(theme);
      },
      onSettings: () => {
        settings += 1;
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Account menu: Ada Park/ }));
    await act(async () => undefined);
    const appearance = screen.getByRole('group', { name: 'Appearance' });
    const choices = within(appearance).getAllByRole('menuitemradio');
    expect(
      choices.map((choice) => [
        choice.getAttribute('aria-label'),
        choice.getAttribute('aria-checked'),
      ]),
    ).toEqual([
      ['System', 'false'],
      ['Light', 'true'],
      ['Dark', 'false'],
    ]);
    fireEvent.click(within(appearance).getByRole('menuitemradio', { name: 'Dark' }));
    expect(themes).toEqual(['dark']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }));
    expect(settings).toBe(1);
  });

  test('the foot is one row with the name over the role, and Sign out is only in its menu, last', async () => {
    const onSignOut = mock(() => undefined);
    render(
      <Sidebar
        groups={GROUPS}
        homeHref="/"
        accountName="Ada Park"
        accountDetail="Operator"
        theme="system"
        onSearch={() => undefined}
        onSettings={() => undefined}
        onTheme={() => undefined}
        onSignOut={onSignOut}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    const row = screen.getByRole('button', { name: /^Account menu: Ada Park/ });
    expect(within(row).getByText('Operator')).toBeInTheDocument();
    fireEvent.click(row);
    await act(async () => undefined);
    const items = screen.getAllByRole('menuitem');
    expect(items.at(-1)).toHaveAccessibleName('Sign out');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  test('Cmd+comma and Ctrl+comma open Settings from anywhere, and the menu shows the key', async () => {
    let settings = 0;
    renderSidebar({
      onSettings: () => {
        settings += 1;
      },
    });
    fireEvent.keyDown(document, { key: ',', code: 'Comma', metaKey: true });
    fireEvent.keyDown(document, { key: ',', code: 'Comma', ctrlKey: true });
    fireEvent.keyDown(document, { key: ',', code: 'Comma' });
    expect(settings).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: /^Account menu: Ada Park/ }));
    await act(async () => undefined);
    expect(
      within(screen.getByRole('menuitem', { name: 'Settings' })).getByText('⌘,'),
    ).toBeInTheDocument();
  });

  test('without a collapse handler there is no collapse button', () => {
    renderSidebar();
    expect(screen.queryByRole('button', { name: 'Collapse sidebar' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Account menu: Ada Park/ })).toBeInTheDocument();
  });
});

const groups: readonly NavGroup[] = [
  {
    label: 'Main',
    hideLabel: true,
    items: [
      {
        id: 'home',
        label: 'Home',
        href: '/',
        icon: Home01Icon,
        count: { value: 2, meaning: 'waiting on you' },
      },
      { id: 'runs', label: 'Runs', href: '/runs', icon: PlayListIcon },
    ],
  },
];

/**
 * Draws the sidebar with spies for each handler.
 * @param collapsed Whether it is folded to its rail.
 * @returns The spies.
 */
function draw(collapsed: boolean) {
  const handlers = { onSearch: mock(), onSettings: mock(), onTheme: mock(), onCollapse: mock() };
  render(
    <Sidebar
      groups={groups}
      current="home"
      homeHref="/"
      accountName="lena@example.com"
      theme="dark"
      collapsed={collapsed}
      {...handlers}
    />,
  );
  return handlers;
}

describe('Sidebar folding', () => {
  test('expanded, it shows the wordmark, the labels and a control that collapses it', () => {
    const handlers = draw(false);
    expect(screen.getByRole('link', { name: 'EDGAR, go to Home' })).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    expect(handlers.onCollapse).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Search cards and runs').classList.contains('sr-only')).toBe(false);
  });

  test('collapsed, it is an icon rail whose controls keep their names', () => {
    const handlers = draw(true);
    expect(screen.queryByRole('link', { name: 'EDGAR, go to Home' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Expand sidebar' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('link', { current: 'page' })).toHaveAccessibleName(
      'Home 2 waiting on you',
    );
    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('href', '/runs');
    expect(screen.getByText('Runs')).toHaveClass('sr-only');
    fireEvent.click(screen.getByRole('button', { name: 'Search cards and runs' }));
    expect(handlers.onSearch).toHaveBeenCalledTimes(1);
    fireEvent.click(toggle);
    expect(handlers.onCollapse).toHaveBeenCalledTimes(1);
  });

  test('Cmd+backslash and Ctrl+backslash fold it from anywhere; the key alone does not', () => {
    const handlers = draw(false);
    fireEvent.keyDown(document, { key: '\\', code: 'Backslash', metaKey: true });
    fireEvent.keyDown(document, { key: '\\', code: 'Backslash', ctrlKey: true });
    fireEvent.keyDown(document, { key: '\\', code: 'Backslash' });
    fireEvent.keyDown(document, { key: 'b', code: 'KeyB', metaKey: true });
    expect(handlers.onCollapse).toHaveBeenCalledTimes(2);
  });

  test('without a collapse handler there is no control and the shortcut does nothing', () => {
    render(
      <Sidebar
        groups={groups}
        homeHref="/"
        accountName="lena@example.com"
        theme="system"
        onSearch={() => undefined}
        onSettings={() => undefined}
        onTheme={() => undefined}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Collapse sidebar' })).toBeNull();
    fireEvent.keyDown(document, { key: '\\', code: 'Backslash', metaKey: true });
  });
});
