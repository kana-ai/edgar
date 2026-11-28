import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { Button } from '#ui/button/index';

describe('Button', () => {
  test('busy keeps the label for screen readers, hides it visually and blocks clicks', () => {
    let clicks = 0;
    render(
      <Button
        busy
        onClick={() => {
          clicks += 1;
        }}
      >
        Approve
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Approve' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Approve')).toHaveClass('opacity-0');
    button.click();
    expect(clicks).toBe(0);
  });

  test('an icon-only button is named by its label', () => {
    render(<Button iconOnly={{ label: 'More actions' }} />);
    expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument();
  });
});
