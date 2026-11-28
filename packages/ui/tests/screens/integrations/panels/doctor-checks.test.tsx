import { describe, expect, test } from 'bun:test';
import { render, screen, within } from '@testing-library/react';
import { DoctorChecks } from '#ui/screens/integrations/panels/doctor-checks';

describe('DoctorChecks', () => {
  test('shows each check once, with a time only when it has one, and a skipped check as skipped', () => {
    render(
      <DoctorChecks
        command="edgar doctor"
        checks={[
          { name: 'OPENAI_API_KEY is set', state: 'ok' },
          { name: 'OPENAI_BASE_URL is not set', state: 'skip' },
          { name: 'Slow', state: 'ok', time: '3m ago' },
        ]}
      />,
    );
    expect(
      screen
        .getAllByRole('listitem')
        .map((item) => [
          within(item).getByRole('paragraph').textContent,
          within(item).queryByText(/ago|now/)?.textContent,
          item.querySelector('[aria-hidden="true"]')?.textContent,
        ]),
    ).toEqual([
      ['OPENAI_API_KEY is set', undefined, 'Done'],
      ['OPENAI_BASE_URL is not set', undefined, 'Stopped'],
      ['Slow', '3m ago', 'Done'],
    ]);
  });
});
