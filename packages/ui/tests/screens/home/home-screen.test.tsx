import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { HOME, storyNav } from '#ui/screens/fixtures/index';
import { HomeScreen } from '#ui/screens/home/home-screen';

describe('HomeScreen', () => {
  test('the sidebar counts every waiting run as waiting, not the rows of the page or project shown', () => {
    render(
      <HomeScreen
        nav={storyNav()}
        waitingCount={70}
        accountName="Ada Park"
        home={{ state: 'loaded', result: { ok: true, value: HOME } }}
        filter="everyone"
        onFilterChange={() => undefined}
        spend={{ today: '$4.10' }}
        project="payments"
        projects={['payments']}
        onProjectChange={() => undefined}
        onSelect={() => undefined}
        onClosePanel={() => undefined}
        onOpenRun={() => undefined}
        onAnswer={() => undefined}
        onApprove={() => undefined}
        onDeny={() => undefined}
        onRetry={() => undefined}
        onOpenRuns={() => undefined}
      />,
    );
    expect(HOME.waiting.length).not.toBe(70);
    expect(screen.getByRole('link', { name: /^Home/ }).textContent).toContain('70 waiting');
    expect(document.body.textContent).not.toContain('on you');
  });
});
