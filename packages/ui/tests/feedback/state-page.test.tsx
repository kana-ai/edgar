import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { StatePage } from '#ui/feedback/index';

describe('StatePage', () => {
  test('a section state shows the given figure, a smaller heading and its action', () => {
    render(
      <StatePage
        size="section"
        figure={<svg role="img" aria-label="An empty filing drawer" />}
        title="No checks yet"
        action={<button type="button">Run checks</button>}
      >
        Checks run after review.
      </StatePage>,
    );
    expect(screen.getByRole('img', { name: 'An empty filing drawer' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'No checks yet' })).toBeInTheDocument();
    expect(screen.getByText('Checks run after review.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run checks' })).toBeInTheDocument();
  });
});
