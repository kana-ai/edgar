import { describe, expect, test } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { HomeHeader } from '#ui/screens/home/home-header';

describe('HomeHeader', () => {
  test('the project menu offers every project and all of them, and a pick shows that project', async () => {
    const picked: (string | undefined)[] = [];
    render(
      <HomeHeader
        filter="everyone"
        onFilterChange={() => undefined}
        spend={{ today: '$4.10' }}
        project="payments"
        projects={['payments', 'platform']}
        onProjectChange={(project) => {
          picked.push(project);
        }}
      />,
    );
    expect(screen.getByText(/^Today/).textContent).toBe('Today, est. $4.10');
    fireEvent.click(screen.getByRole('button', { name: 'payments' }));
    await act(async () => undefined);
    const choices = screen.getAllByRole('menuitemradio');
    expect(choices.map((choice) => choice.textContent)).toEqual([
      'All projects',
      'payments',
      'platform',
    ]);
    expect(choices[1]?.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'platform' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'All projects' }));
    expect(picked).toEqual(['platform', undefined]);
  });

  test('a daily limit shows after the spend when one is set', () => {
    render(
      <HomeHeader
        filter="everyone"
        onFilterChange={() => undefined}
        spend={{ today: '$4.10', limit: '$150' }}
        projects={[]}
        onProjectChange={() => undefined}
      />,
    );
    expect(screen.getByText(/^Today/).textContent).toBe('Today, est. $4.10 of $150');
  });

  test('shows no spend to a person who may not see costs', () => {
    render(
      <HomeHeader
        filter="everyone"
        onFilterChange={() => undefined}
        projects={[]}
        onProjectChange={() => undefined}
      />,
    );
    expect(screen.queryByText(/Today/)).toBeNull();
  });
});
