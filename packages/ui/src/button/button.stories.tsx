import { expect, fn, userEvent, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { Icon, StopCircleIcon } from '#ui/icon/index';
import { Button, type ButtonProps } from './button';

const meta = {
  title: 'Primitives/Button',
  component: Button,
  args: { children: 'Approve', onClick: fn<NonNullable<ButtonProps['onClick']>>() },
  argTypes: {
    variant: { control: 'inline-radio', options: ['primary', 'secondary', 'quiet', 'danger'] },
    size: { control: 'inline-radio', options: ['md', 'lg'] },
  },
} satisfies Meta<typeof Button>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  args: { variant: 'primary' },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Approve' }));
    await expect(args.onClick).toHaveBeenCalledOnce();
  },
};

export const Variants: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'Variants',
          content: (
            <>
              <Button variant="primary">Approve</Button>
              <Button variant="secondary">Request changes</Button>
              <Button variant="quiet">Skip</Button>
              <Button variant="danger" startIcon={<Icon icon={StopCircleIcon} />}>
                Stop run
              </Button>
            </>
          ),
        },
        {
          title: 'Sizes',
          content: (
            <>
              <Button size="md">Medium</Button>
              <Button size="lg">Large</Button>
            </>
          ),
        },
        {
          title: 'States',
          description: 'Busy keeps the width and blocks a second press.',
          content: (
            <>
              <Button variant="primary" busy>
                Approve
              </Button>
              <Button disabled>Disabled</Button>
              <Button iconOnly={{ label: 'Stop run' }} startIcon={<Icon icon={StopCircleIcon} />} />
            </>
          ),
        },
      ]}
    />
  ),
};

export const Busy: Story = {
  args: { variant: 'primary', busy: true },
  play: async ({ args, canvasElement }) => {
    const button = within(canvasElement).getByRole('button', { name: 'Approve' });
    await expect(button).toHaveAttribute('aria-busy', 'true');
    /* Busy keeps its colour; only a disabled button fades. */
    await expect(getComputedStyle(button).opacity).toBe('1');
    await userEvent.click(button, { pointerEventsCheck: 0 });
    await expect(args.onClick).not.toHaveBeenCalled();
  },
};
