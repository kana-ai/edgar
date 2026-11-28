import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { QUESTION_RUN } from '#ui/screens/fixtures/index';
import { SummaryPanel } from '#ui/screens/summary/index';

describe('SummaryPanel', () => {
  test('the ticket in its header opens its tracker in a new tab', () => {
    const ticketHref = 'https://linear.app/acme/issue/PLAT-418';
    render(<SummaryPanel summary={{ ...QUESTION_RUN, ticketHref }} onOpenRun={() => undefined} />);
    const link = screen.getByRole('link', { name: QUESTION_RUN.ticket });
    expect([
      link.getAttribute('href'),
      link.getAttribute('target'),
      link.getAttribute('rel'),
    ]).toEqual([ticketHref, '_blank', 'noreferrer']);
  });
});
