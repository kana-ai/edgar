import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { LoadMore } from '#ui/data-display/index';

describe('LoadMore', () => {
  test('says how much is shown and loads the next page on a click', () => {
    let loads = 0;
    render(
      <LoadMore
        note="50 of 120 files"
        onLoad={() => {
          loads += 1;
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(loads).toBe(1);
    expect(screen.getByText('50 of 120 files').tagName).toBe('SPAN');
  });

  test('a busy load keeps its name for screen readers and takes no second click', () => {
    let loads = 0;
    render(
      <LoadMore
        label="See all in Runs"
        busy
        onLoad={() => {
          loads += 1;
        }}
      />,
    );
    const button = screen.getByRole('button', { name: 'See all in Runs' });
    fireEvent.click(button);
    expect([button.getAttribute('aria-busy'), loads]).toEqual(['true', 0]);
  });
});
