import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Pagination, type PaginationProps } from './pagination';

/**
 * Keeps the page and size in state, so the pager moves as it would on a screen.
 * @param props The pager's starting place and spies.
 * @returns The pager.
 */
const Stateful = (props: PaginationProps) => {
  const [page, setPage] = useState(props.page);
  const [size, setSize] = useState(props.size);
  return (
    <Pagination
      {...props}
      page={page}
      size={size}
      onPageChange={(next) => {
        setPage(next);
        props.onPageChange(next);
      }}
      onSizeChange={(next) => {
        setSize(next);
        setPage(1);
        props.onSizeChange?.(next);
      }}
    />
  );
};

const meta = {
  title: 'Navigation/Pagination',
  component: Pagination,
  render: (args) => <Stateful {...args} />,
  args: {
    page: 1,
    size: 50,
    total: 312,
    noun: 'runs',
    onPageChange: fn<PaginationProps['onPageChange']>(),
    onSizeChange: fn<NonNullable<PaginationProps['onSizeChange']>>(),
  },
  decorators: [
    (Story) => (
      <div className="w-[720px] max-w-full bg-panel">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Pagination>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Light: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('1–50 of 312 runs')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Page 7' }));
    await expect(args.onPageChange).toHaveBeenCalledWith(7);
    await expect(canvas.getByText('301–312 of 312 runs')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Page 7' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  },
};

export const ManyPagesDark: Story = {
  name: 'Many pages, dark',
  globals: { colorScheme: 'dark' },
  args: { page: 6, size: 20, total: 312 },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const pages = within(canvas.getByRole('navigation', { name: 'Pages' }));
    await expect(pages.getAllByRole('button', { name: /^Page / })).toHaveLength(5);
    await expect(pages.getByRole('button', { name: 'Page 16' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Next page' }));
    await expect(args.onPageChange).toHaveBeenCalledWith(7);
    await userEvent.click(canvas.getByRole('combobox', { name: 'Rows per page' }));
    await userEvent.click(await within(document.body).findByRole('option', { name: '50' }));
    await expect(args.onSizeChange).toHaveBeenCalledWith(50);
    await expect(canvas.getByText('1–50 of 312 runs')).toBeVisible();
    await waitFor(() => expect(within(document.body).queryByRole('listbox')).toBeNull());
  },
};

export const Empty: Story = {
  args: { total: 0 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('0 runs')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Next page' })).toBeDisabled();
  },
};

export const Phone: Story = {
  name: 'Phone, 375',
  decorators: [
    (Story) => (
      <div className="w-[343px] bg-panel">
        <Story />
      </div>
    ),
  ],
  args: { page: 2, size: 50, total: 312 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('2 of 7')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Page 2' })).toBeNull();
  },
};

export const UnderScrollingRows: Story = {
  name: 'Under rows that scroll',
  decorators: [
    (Story) => (
      <div
        data-testid="scroller"
        className="flex h-60 w-[720px] max-w-full flex-col overflow-y-auto bg-panel"
      >
        {Array.from({ length: 30 }, (_unused, index) => (
          <p key={index} className="m-0 shrink-0 px-4.5 py-2 text-body text-ink">
            Run {index + 1}
          </p>
        ))}
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const box = within(canvasElement).getByTestId('scroller').getBoundingClientRect();
    const pager = within(canvasElement)
      .getByText('1–50 of 312 runs')
      .parentElement?.getBoundingClientRect();
    await expect(pager?.bottom).toBeCloseTo(box.bottom, 0);
    await expect(pager?.top ?? Infinity).toBeLessThan(box.bottom);
  },
};
