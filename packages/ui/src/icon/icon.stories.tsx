import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Field, Input } from '#ui/field/index';
import * as exported from './index';
import { Icon, type IconSvgElement } from './index';

/** Every Hugeicon the package re-exports, by its export name. */
const ICONS = Object.entries(exported).flatMap(([name, value]): [string, IconSvgElement][] =>
  name !== 'Icon' && typeof value !== 'function' ? [[name, value]] : [],
);

const BY_NAME = Object.fromEntries(ICONS);

const meta = {
  title: 'Primitives/Icon',
  component: Icon,
  args: { icon: exported.GitPullRequestIcon, size: 16 },
  argTypes: {
    icon: { control: 'select', options: Object.keys(BY_NAME), mapping: BY_NAME },
    size: { control: 'inline-radio', options: [14, 16, 20] },
    label: { control: 'text' },
  },
} satisfies Meta<typeof Icon>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  args: { label: 'Pull request' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('img', { name: 'Pull request' })).toBeVisible();
  },
};

export const Decorative: Story = {
  play: async ({ canvasElement }) => {
    const svg = canvasElement.querySelector('svg');
    await expect(svg).toHaveAttribute('aria-hidden', 'true');
    await expect(within(canvasElement).queryByRole('img')).toBeNull();
  },
};

export const Sizes: Story = {
  render: (args) => (
    <div className="flex items-end gap-6 text-ink">
      {([14, 16, 20] as const).map((size) => (
        <figure key={size} className="m-0 flex flex-col items-center gap-1.5">
          <Icon icon={args.icon} size={size} />
          <figcaption className="font-mono text-meta text-muted">{size}px</figcaption>
        </figure>
      ))}
    </div>
  ),
};

const Gallery = () => {
  const [query, setQuery] = useState('');
  const shown = ICONS.filter(([name]) => name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="flex flex-col gap-4">
      <Field.Root className="max-w-70">
        <Field.Label>Search icons</Field.Label>
        <Input
          value={query}
          onValueChange={setQuery}
          placeholder="git, arrow, clock"
          type="search"
        />
        <Field.Description>
          {shown.length} of {ICONS.length} icons
        </Field.Description>
      </Field.Root>
      <ul
        aria-label="Icons"
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2 p-0"
      >
        {shown.map(([name, icon]) => (
          <li
            key={name}
            className="flex flex-col items-center gap-2 rounded-control bg-panel px-2 py-4 text-ink shadow-card"
          >
            <Icon icon={icon} size={20} />
            <span className="max-w-full truncate font-mono text-meta text-muted">{name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** Every icon exported from `#ui/icon/index`; type to filter by name. */
export const AllIcons: Story = {
  render: () => <Gallery />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = canvas.getByRole('list', { name: 'Icons' });
    await expect(within(list).getAllByRole('listitem')).toHaveLength(ICONS.length);
    await userEvent.type(canvas.getByRole('searchbox', { name: 'Search icons' }), 'git');
    const git = ICONS.filter(([name]) => name.toLowerCase().includes('git'));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(git.length));
    for (const item of within(list).getAllByRole('listitem')) {
      await expect(item).toHaveTextContent(/git/i);
    }
  },
};
