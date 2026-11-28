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
      <div className="w-[720px] max-w-full bg-canvas">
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
    await userEvent.click(await within(document.body).findByRole('option', { name: '100' }));
    await expect(args.onSizeChange).toHaveBeenCalledWith(100);
    await expect(canvas.getByText('1–100 of 312 runs')).toBeVisible();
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
      <div className="w-[343px] bg-canvas">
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
