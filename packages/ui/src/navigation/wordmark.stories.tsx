import { expect, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { Wordmark } from './wordmark';

const meta = {
  title: 'Navigation/Wordmark',
  component: Wordmark,
  args: { label: 'EDGAR' },
} satisfies Meta<typeof Wordmark>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Standalone: Story = {
  args: { className: 'text-ink' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('img', { name: 'EDGAR' })).toBeVisible();
  },
};

export const InsideALabelledLink: Story = {
  args: { label: undefined },
  render: (args) => (
    <a
      href="#home"
      aria-label="EDGAR, go to Home"
      className="inline-flex h-7.5 items-center rounded-[8px] px-1.5 text-ink"
    >
      <Wordmark {...args} />
    </a>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('link', { name: 'EDGAR, go to Home' })).toBeVisible();
    await expect(canvas.queryByRole('img')).toBeNull();
  },
};

export const Sizes: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'Sizes',
          description:
            'The default 14px sits in the sidebar; scale it with height and width together.',
          content: (
            <div className="flex items-end gap-6 text-ink">
              <Wordmark label="EDGAR, 14px" />
              <Wordmark label="EDGAR, 20px" className="h-5 w-21.5" />
              <Wordmark label="EDGAR, 32px" className="h-8 w-34.5" />
            </div>
          ),
        },
        {
          title: 'Colour',
          description: 'It takes the text colour around it.',
          content: (
            <div className="flex items-center gap-6">
              <Wordmark label="EDGAR in ink" className="text-ink" />
              <Wordmark label="EDGAR in muted" className="text-muted" />
            </div>
          ),
        },
      ]}
    />
  ),
};
