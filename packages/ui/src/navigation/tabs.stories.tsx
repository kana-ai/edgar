import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Tab, TabList, TabPanel, Tabs, type TabsProps } from './tabs';

const Panels = () => (
  <>
    <TabPanel value="steps" className="pt-3 text-body text-text">
      Plan, Build, Review round 2 and Checks for R-2492.
    </TabPanel>
    <TabPanel value="changes" className="pt-3 text-body text-text">
      6 files changed on plat-409-retry-webhooks.
    </TabPanel>
    <TabPanel value="checks" className="pt-3 text-body text-text">
      3 checks: lint, unit tests, type check.
    </TabPanel>
    <TabPanel value="transcript" className="pt-3 text-body text-text">
      The agent’s turns, newest last.
    </TabPanel>
  </>
);

const RunTabs = () => (
  <TabList label="Run views">
    <Tab value="steps">Steps</Tab>
    <Tab value="changes" count="6 files">
      Changes
    </Tab>
    <Tab value="checks" count={3}>
      Checks
    </Tab>
    <Tab value="transcript">Transcript</Tab>
  </TabList>
);

const meta = {
  title: 'Navigation/Tabs',
  component: Tabs,
  args: {
    defaultValue: 'steps',
    onValueChange: fn<NonNullable<TabsProps['onValueChange']>>(),
    children: null,
  },
  argTypes: { children: { control: false } },
  render: (args) => (
    <Tabs {...args}>
      <RunTabs />
      <Panels />
    </Tabs>
  ),
} satisfies Meta<typeof Tabs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const steps = canvas.getByRole('tab', { name: 'Steps' });
    await expect(steps).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(steps);
    await userEvent.keyboard('{ArrowRight}');
    const changes = canvas.getByRole('tab', { name: /Changes/ });
    await expect(changes).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(canvas.getByRole('tab', { name: /Checks/ })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    await expect(changes).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(changes).toHaveAttribute('aria-selected', 'true');
    await expect(args.onValueChange).toHaveBeenLastCalledWith('changes');
    await expect(canvas.getByRole('tabpanel', { name: /Changes/ })).toHaveTextContent(
      '6 files changed',
    );
  },
};

export const StartsOnChecks: Story = {
  args: { defaultValue: 'checks' },
};

const Controlled = ({ onValueChange }: { onValueChange: (value: string) => void }) => {
  const [value, setValue] = useState('transcript');
  return (
    <div className="flex flex-col gap-2">
      <Tabs
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onValueChange(next);
        }}
      >
        <RunTabs />
        <Panels />
      </Tabs>
      <p className="m-0 text-meta text-muted">Showing: {value}</p>
    </div>
  );
};

export const ControlledValue: Story = {
  render: (args) => (
    <Controlled
      onValueChange={args.onValueChange ?? fn<NonNullable<TabsProps['onValueChange']>>()}
    />
  ),
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: 'Steps' }));
    await expect(args.onValueChange).toHaveBeenLastCalledWith('steps');
    await expect(canvas.getByText('Showing: steps')).toBeVisible();
  },
};
