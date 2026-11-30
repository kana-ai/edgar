import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { DaysTable } from '#ui/screens/usage/tables/days-table';
import { StagesTable } from '#ui/screens/usage/tables/stages-table';

const stage = (name: string) => ({
  name,
  runsOn: 'claude-code',
  runs: '1',
  tokensIn: '1K',
  tokensOut: '1K',
  cents: 1,
});

const day = (key: string) => ({ key, label: key, long: key, cents: 1, estimateCents: 0 });

describe('the By stage and By day totals', () => {
  test('read the ledger total the server summed once, never the rounded rows added up', () => {
    render(<StagesTable rows={[stage('plan'), stage('review')]} totalCents={3} narrow={false} />);
    render(
      <DaysTable
        rows={[day('2026-11-28'), day('2026-11-29')]}
        totalCents={3}
        onOpenDay={() => undefined}
      />,
    );
    expect(screen.getAllByText('$0.03 in all, the same ledger as By run')).toHaveLength(2);
  });
});
