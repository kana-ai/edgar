import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { QuestionCard } from '#ui/screens/chat/operator-cards';
import { STAGING_QUESTION } from '#ui/screens/fixtures/index';

const ticketHref = 'https://linear.app/acme/issue/PLAT-418';

const question = { ...STAGING_QUESTION, ticketHref };

describe('QuestionCard', () => {
  test('names the ticket the answer is written to as a link to its tracker, before and after', () => {
    const { unmount } = render(
      <QuestionCard question={question} canAct onAnswer={() => undefined} />,
    );
    const asked = screen.getByRole('link', { name: 'PLAT-418' });
    expect([asked.getAttribute('href'), asked.getAttribute('target')]).toEqual([
      ticketHref,
      '_blank',
    ]);
    unmount();
    render(
      <QuestionCard
        question={question}
        answered="staging-eu-2"
        canAct
        onAnswer={() => undefined}
      />,
    );
    expect(screen.getByRole('link', { name: 'PLAT-418' })).toHaveAttribute('rel', 'noreferrer');
  });
});
