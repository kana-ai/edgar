import { expect, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { Kbd } from './kbd';

const meta = {
  title: 'Primitives/Kbd',
  component: Kbd,
  args: { children: '⌘K' },
} satisfies Meta<typeof Kbd>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('⌘K').tagName).toBe('KBD');
  },
};

export const Keys: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'Shortcuts',
          content: (
            <>
              <Kbd>⌘K</Kbd>
              <Kbd>Ctrl K</Kbd>
              <Kbd>Esc</Kbd>
              <Kbd>F8</Kbd>
            </>
          ),
        },
        {
          title: 'Single keys',
          description: 'Arrows and Enter keep the 20px square.',
          content: (
            <>
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              <Kbd>↵</Kbd>
              <Kbd>⌘</Kbd>
            </>
          ),
        },
        {
          title: 'In a line',
          content: (
            <p className="m-0 inline-flex items-center gap-[5px] text-meta text-muted">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> move <Kbd>↵</Kbd> open
            </p>
          ),
        },
      ]}
    />
  ),
};
