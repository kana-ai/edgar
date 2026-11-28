import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { type RunState, StatusChip, StatusIcon } from '#ui/data-display/index';
import {
  BubbleChatQuestionIcon,
  GitPullRequestIcon,
  Icon,
  type IconSvgElement,
  StopCircleIcon,
  Tick02Icon,
} from '#ui/icon/index';

const CASES = [
  ['pending', 'Queued'],
  ['claimed', 'Starting'],
  ['running', 'Running'],
  ['waiting', 'Waiting on you'],
  ['succeeded', 'Done'],
  ['failed', 'Failed'],
  ['cancelled', 'Stopped'],
  ['parked', 'Parked'],
] as const satisfies readonly (readonly [RunState, string])[];

describe('Status', () => {
  test.each(CASES)('%s reads as "%s"', (state, label) => {
    render(<StatusIcon state={state} />);
    expect(screen.getByText(label)).toHaveClass('sr-only');
  });

  test('a chip label can be overridden', () => {
    render(<StatusChip state="succeeded" label="Merged" />);
    expect(screen.getByText('Merged')).toBeInTheDocument();
  });

  const svgOf = (icon: IconSvgElement): string =>
    render(<Icon icon={icon} size={14} />).container.innerHTML;

  test.each([
    ['waiting', undefined, BubbleChatQuestionIcon],
    ['succeeded', undefined, Tick02Icon],
    ['cancelled', undefined, StopCircleIcon],
    ['waiting', GitPullRequestIcon, GitPullRequestIcon],
  ] as const)('a %s chip draws its icon, or the one it is given', (state, icon, expected) => {
    const chip = render(<StatusChip state={state} icon={icon} />).container;
    expect(chip.querySelector('svg')?.outerHTML).toBe(svgOf(expected));
  });

  test('the small chip fits a table cell: 11px text and a 12px mark', () => {
    const chip = render(<StatusChip size="sm" state="waiting" />).container.firstElementChild;
    expect(chip).toHaveClass('h-[18px]', 'text-[11px]');
    expect(chip?.querySelector('[aria-hidden="true"]')).toHaveClass('size-3');
  });
});
