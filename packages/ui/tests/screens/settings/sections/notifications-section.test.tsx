import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NOTIFICATIONS } from '#ui/screens/fixtures/settings';
import { NotificationsSection } from '#ui/screens/settings/sections/notifications-section';
import type { Editing } from '#ui/screens/settings/sections/settings-rows';
import type { ReviewLevel } from '#ui/screens/settings/types';

const editing: Editing = {
  readOnly: true,
  admin: 'ada',
  change: undefined,
  justChanged: undefined,
  onEdit: () => undefined,
};

/**
 * Draws Notifications at a review level, and records each level picked.
 * @param reviewLevel The level picked, null for none.
 * @returns The levels picked.
 */
function drawn(reviewLevel: ReviewLevel | null): ReviewLevel[] {
  const picked: ReviewLevel[] = [];
  render(
    <NotificationsSection
      data={{ ...NOTIFICATIONS, reviewLevel }}
      editing={editing}
      onNotify={() => undefined}
      onReviewLevel={(level) => {
        picked.push(level);
      }}
      onChatLink={() => undefined}
      onChatUnlink={() => undefined}
      onEmailTest={async () => undefined}
      onRetry={() => undefined}
    />,
  );
  return picked;
}

/**
 * Reads which of the four levels is chosen in the Pull request reviews group.
 * @returns Each radio's checked state, in order.
 */
function checkedLevels(): readonly (string | null)[] {
  const group = within(screen.getByRole('radiogroup', { name: 'Pull request reviews' }));
  return group.getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'));
}

describe('NotificationsSection', () => {
  test('shows Pull request reviews with the default chosen and said while none is picked, and reports a pick', () => {
    const picked = drawn(null);
    expect([
      screen.getByRole('heading', { name: 'Pull request reviews' }).textContent,
      screen.getByText(/You haven’t picked one, so the default applies\./).textContent,
      screen.getByText('Default').textContent,
      screen.getByText('EDGAR asks you before every fix.').textContent,
    ]).toEqual([
      'Pull request reviews',
      'How much EDGAR may do on pull requests you write. You haven’t picked one, so the default applies.',
      'Default',
      'EDGAR asks you before every fix.',
    ]);
    expect(checkedLevels()).toEqual(['true', 'false', 'false', 'false']);
    fireEvent.click(screen.getByRole('radio', { name: /Review only/ }));
    expect(new Set(picked)).toEqual(new Set(['review_only']));
  });

  test('shows the level a person picked, with no line about the default', () => {
    drawn('ask_everything');
    expect(checkedLevels()).toEqual(['false', 'false', 'true', 'false']);
    expect(screen.queryByText(/You haven’t picked one/)).toBeNull();
  });
});
