import { expect, waitFor, within } from 'storybook/test';

/**
 * Checks on a phone that a panel stays put while its log scrolls on its own, and that nothing scrolls sideways.
 * @param canvasElement The story's root.
 * @param name The panel's label.
 */
export const logScrollsAlone = async (canvasElement: HTMLElement, name: string) => {
  await expect(window.innerWidth).toBe(390);
  const panel = await within(canvasElement).findByRole('complementary', { name });
  await waitFor(() => expect(panel).toBeVisible());
  /* Waits out the panel's slide in, which starts it a few pixels to the right. */
  await waitFor(() =>
    expect(Math.round(panel.getBoundingClientRect().right)).toBeLessThanOrEqual(390),
  );
  const log = within(panel).getByRole('log', { name: 'What it said' });
  await waitFor(() => expect(log.scrollHeight).toBeGreaterThan(log.clientHeight));
  const top = log.getBoundingClientRect().top;
  log.scrollTop = log.scrollHeight;
  await waitFor(() => expect(log.scrollTop).toBeGreaterThan(0));
  await expect(log.getBoundingClientRect().top).toBe(top);
  await expect(getComputedStyle(log).overflowX).toBe('hidden');
  const edge = Math.round(log.getBoundingClientRect().right);
  for (const element of log.querySelectorAll('*')) {
    const box = element.getBoundingClientRect();
    if (box.width > 0 && element.closest('[aria-hidden="true"]') === null)
      await expect(Math.round(box.right)).toBeLessThanOrEqual(edge);
  }
  await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(390);
};
