import type { ReactNode } from 'react';
import { expect } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import {
  AiBrain01Icon,
  Alert02Icon,
  CommandLineIcon,
  File01Icon,
  GitCommitIcon,
  Icon,
  TestTube01Icon,
} from '#ui/icon/index';
import { KindTile, type TileTone } from './kind-tile';

const TONES = [
  'model',
  'tool',
  'stage',
  'bad',
  'wait',
  'todo',
] as const satisfies readonly TileTone[];

const meta = {
  title: 'Data display/Kind tile',
  component: KindTile,
  args: { tone: 'model', children: <Icon icon={AiBrain01Icon} size={14} /> },
  argTypes: {
    tone: { control: 'inline-radio', options: TONES },
    children: { control: false },
  },
} satisfies Meta<typeof KindTile>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ canvasElement }) => {
    const tile = canvasElement.querySelector('span');
    await expect(tile).toHaveAttribute('aria-hidden', 'true');
    await expect(tile).toHaveClass('bg-model');
  },
};

export const StageNumber: Story = {
  args: { tone: 'stage', children: 4 },
};

const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex w-36 items-center gap-2 text-body text-ink">
    {children}
    <span>{label}</span>
  </div>
);

export const AllTones: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'What a step is',
          content: (
            <>
              <Labelled label="Model turn">
                <KindTile tone="model">
                  <Icon icon={AiBrain01Icon} size={14} />
                </KindTile>
              </Labelled>
              <Labelled label="Tool call">
                <KindTile tone="tool">
                  <Icon icon={CommandLineIcon} size={14} />
                </KindTile>
              </Labelled>
              <Labelled label="Test run">
                <KindTile tone="tool">
                  <Icon icon={TestTube01Icon} size={14} />
                </KindTile>
              </Labelled>
              <Labelled label="Commit">
                <KindTile tone="tool">
                  <Icon icon={GitCommitIcon} size={14} />
                </KindTile>
              </Labelled>
              <Labelled label="Changed file">
                <KindTile tone="tool">
                  <Icon icon={File01Icon} size={14} />
                </KindTile>
              </Labelled>
            </>
          ),
        },
        {
          title: 'Stages',
          description: 'A stage shows its number; a stage not started yet is an outline.',
          content: (
            <>
              <Labelled label="Plan">
                <KindTile tone="stage">2</KindTile>
              </Labelled>
              <Labelled label="Build">
                <KindTile tone="stage">3</KindTile>
              </Labelled>
              <Labelled label="Checks">
                <KindTile tone="todo">5</KindTile>
              </Labelled>
            </>
          ),
        },
        {
          title: 'How it ended',
          content: (
            <>
              <Labelled label="Failed">
                <KindTile tone="bad">
                  <Icon icon={Alert02Icon} size={14} />
                </KindTile>
              </Labelled>
              <Labelled label="Waiting on you">
                <KindTile tone="wait">
                  <Icon icon={CommandLineIcon} size={14} />
                </KindTile>
              </Labelled>
            </>
          ),
        },
      ]}
    />
  ),
};
