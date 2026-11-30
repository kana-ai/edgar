import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { AUDIT_RUN, storyNav } from '#ui/screens/fixtures/index';
import { RunScreen } from '#ui/screens/run/run-screen';
import type { RunPage } from '#ui/screens/run/types';

const ticketHref = 'https://linear.app/acme/issue/PLAT-1';

const pullHref = 'https://github.com/acme/web/pull/7';

const RUN: RunPage = {
  ...AUDIT_RUN,
  ticketHref,
  meta: [...AUDIT_RUN.meta, { text: 'pull request #7', href: pullHref, external: true }],
};

/**
 * Checks a link opens its address in a new tab and sends no referrer.
 * @param link The link.
 * @param href Where it should open.
 */
function opensApart(link: HTMLElement, href: string): void {
  expect(link).toHaveAttribute('href', href);
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noreferrer');
}

describe('RunScreen header', () => {
  test('the ticket and the pull request open in a new tab', () => {
    render(
      <RunScreen
        nav={storyNav()}
        waitingCount={0}
        accountName="Ada Park"
        run={{ state: 'loaded', result: { ok: true, value: RUN } }}
        onStop={() => ({ ok: true })}
        onRerun={() => ({ ok: true })}
        onRetry={() => undefined}
        onResume={() => undefined}
        onShare={() => undefined}
        onCancel={() => undefined}
        onMore={() => undefined}
        onStepAction={() => undefined}
        onCopy={() => undefined}
        onDownloadTranscript={() => undefined}
        onReload={() => undefined}
      />,
    );
    opensApart(screen.getByRole('link', { name: RUN.ticket }), ticketHref);
    opensApart(screen.getByRole('link', { name: 'pull request #7' }), pullHref);
  });
});
