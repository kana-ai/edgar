import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Key01Icon } from '#ui/icon/index';
import { NotificationFrame } from './notification-frame';

const Page = () => (
  <div className="flex flex-1 flex-col gap-1 p-6">
    <h1 className="m-0 text-title font-semibold text-ink">Home</h1>
    <p className="m-0 text-body text-muted">4 runs are waiting on you.</p>
  </div>
);

const meta = {
  title: 'Shell/Notification frame',
  component: NotificationFrame,
  parameters: { layout: 'fullscreen' },
  args: { children: <Page /> },
  argTypes: { children: { control: false } },
} satisfies Meta<typeof NotificationFrame>;

export default meta;

type Story = StoryObj<typeof meta>;

export const AllWell: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('status')).toBeNull();
    await expect(canvas.queryByRole('alert')).toBeNull();
  },
};

const retry = fn<() => void>();

export const Warning: Story = {
  args: {
    notice: {
      status: 'warning',
      message: (
        <>
          <b>Connection lost.</b> Retrying in 4 s.
        </>
      ),
      action: { label: 'Retry now', onClick: retry },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('Connection lost.');
    await userEvent.click(canvas.getByRole('button', { name: 'Retry now' }));
    await expect(retry).toHaveBeenCalled();
  },
};

const reconnect = fn<() => void>();

export const ErrorNotice: Story = {
  name: 'Error',
  args: {
    notice: {
      status: 'error',
      icon: Key01Icon,
      message: (
        <>
          <b>GitHub turned down the token.</b> Runs stay paused until you reconnect.
        </>
      ),
      action: { label: 'Reconnect', onClick: reconnect },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('alert')).toHaveTextContent('GitHub turned down the token.');
    await userEvent.click(canvas.getByRole('button', { name: 'Reconnect' }));
    await expect(reconnect).toHaveBeenCalled();
  },
};

export const WithoutAction: Story = {
  args: {
    notice: {
      status: 'warning',
      message: (
        <>
          <b>Linear is slow to answer.</b> Ticket updates may lag by a minute.
        </>
      ),
    },
  },
};
