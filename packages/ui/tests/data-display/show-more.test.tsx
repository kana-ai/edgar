import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { ShowMore } from '#ui/data-display/index';

describe('ShowMore', () => {
  test('long content opens and closes in place, the button saying which', () => {
    render(<ShowMore long>{(open) => <p>{open ? 'all of it' : 'the start'}</p>}</ShowMore>);
    const button = screen.getByRole('button', { name: 'Show more' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button);
    expect(screen.getByText('all of it')).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveTextContent('Show less');
    fireEvent.click(button);
    expect(screen.getByText('the start')).toBeInTheDocument();
  });

  test('short content shows whole, with no button', () => {
    render(<ShowMore long={false}>{(open) => <p>{open ? 'all of it' : 'the start'}</p>}</ShowMore>);
    expect(screen.getByText('all of it')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
