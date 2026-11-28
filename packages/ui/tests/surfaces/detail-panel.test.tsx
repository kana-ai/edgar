import { describe, expect, test } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DetailPanel } from '#ui/surfaces/index';

const panel = (open: boolean, onClose: () => void) => (
  <DetailPanel
    open={open}
    onClose={onClose}
    label="Step details"
    tile={<span>6</span>}
    title="Merge"
    sub="Stage 6 · took 4m"
    status={<span>Merged</span>}
  >
    <p>Properties</p>
  </DetailPanel>
);

describe('DetailPanel', () => {
  test('shows the header and body, and the close button calls back', () => {
    let closed = 0;
    render(
      panel(true, () => {
        closed += 1;
      }),
    );
    const aside = screen.getByRole('complementary', { name: 'Step details' });
    expect(aside).toHaveTextContent('Stage 6 · took 4m');
    expect(screen.getByRole('heading', { name: 'Merge' })).toBeInTheDocument();
    expect(screen.getByText('Properties')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }));
    expect(closed).toBe(1);
  });

  test('closing plays the exit, then unmounts', async () => {
    const noop = () => undefined;
    const { rerender } = render(panel(true, noop));
    rerender(panel(false, noop));
    expect(screen.getByRole('complementary')).toHaveAttribute('data-closing', 'true');
    await act(() => Bun.sleep(240));
    expect(screen.queryByRole('complementary')).toBeNull();
  });
});
