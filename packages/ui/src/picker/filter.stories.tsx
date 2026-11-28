import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { FilterChip, FilterRow } from './filter';
import { PickOne } from './pick-one';

const PROJECTS = ['payments', 'web', 'api', 'platform', 'mobile', 'docs', 'search', 'billing'].map(
  (slug) => ({ value: slug, label: slug }),
);

const STAGES = ['Planning', 'Building', 'Reviewing', 'Waiting'].map((label) => ({
  value: label.toLowerCase(),
  label,
}));

type DemoProps = {
  onApply: (filter: string, value: string) => void;
  onClearAll: () => void;
  defaultOpen?: boolean | undefined;
  project?: string | undefined;
};

/**
 * One filter pill with a draft that Apply sets, the way the Runs filters keep theirs.
 * @param props The filter's name, options, value and handler.
 * @returns The pill.
 */
const Chip = (props: {
  label: string;
  options: typeof PROJECTS;
  value: string;
  defaultOpen?: boolean | undefined;
  onSet: (value: string) => void;
}) => {
  const [draft, setDraft] = useState(props.value);
  const shown = props.options.find((option) => option.value === props.value)?.label;
  return (
    <FilterChip
      label={props.label}
      value={shown}
      defaultOpen={props.defaultOpen}
      applyDisabled={draft === '' || draft === props.value}
      onOpenChange={(open) => {
        if (open) setDraft(props.value);
      }}
      onApply={() => {
        props.onSet(draft);
      }}
      onClear={() => {
        props.onSet('');
      }}
    >
      <PickOne
        label={props.label}
        value={draft}
        options={props.options}
        onValueChange={setDraft}
        placeholder={`Choose a ${props.label.toLowerCase()}`}
      />
    </FilterChip>
  );
};

/**
 * A row of two filters, a long searchable one and a short one, with Clear filters and a tally.
 * @param props The handlers and the starting state.
 * @returns The row.
 */
const Demo = ({ onApply, onClearAll, defaultOpen, project: start = '' }: DemoProps) => {
  const [project, setProject] = useState(start);
  const [stage, setStage] = useState('');
  return (
    <FilterRow
      active={project !== '' || stage !== ''}
      onClearAll={() => {
        setProject('');
        setStage('');
        onClearAll();
      }}
      end="312 runs"
    >
      <Chip
        label="Project"
        options={PROJECTS}
        value={project}
        defaultOpen={defaultOpen}
        onSet={(value) => {
          setProject(value);
          onApply('project', value);
        }}
      />
      <Chip
        label="Stage"
        options={STAGES}
        value={stage}
        onSet={(value) => {
          setStage(value);
          onApply('stage', value);
        }}
      />
    </FilterRow>
  );
};

const meta = {
  title: 'Picker/Filters',
  component: Demo,
  args: { onApply: fn<DemoProps['onApply']>(), onClearAll: fn<DemoProps['onClearAll']>() },
  decorators: [
    (Story) => (
      <div className="w-[720px] max-w-full bg-canvas p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Demo>;

export default meta;

type Story = StoryObj<typeof meta>;

const page = () => within(document.body);

export const Light: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Project' }));
    const panel = within(await page().findByRole('dialog', { name: 'Filter by project' }));
    await expect(panel.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await userEvent.type(panel.getByRole('combobox', { name: 'Project' }), 'pay');
    await userEvent.click(await page().findByRole('option', { name: 'payments' }));
    await userEvent.click(panel.getByRole('button', { name: 'Apply' }));
    await expect(args.onApply).toHaveBeenCalledWith('project', 'payments');
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
    await expect(canvas.getByRole('button', { name: /Project\s*payments/ })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(args.onClearAll).toHaveBeenCalledOnce();
  },
};

export const SearchNothingDark: Story = {
  name: 'Search finds nothing, dark',
  globals: { colorScheme: 'dark' },
  args: { defaultOpen: true },
  play: async () => {
    const panel = within(await page().findByRole('dialog', { name: 'Filter by project' }));
    await userEvent.type(panel.getByRole('combobox', { name: 'Project' }), 'zzz');
    await expect(await page().findByText('Nothing matches')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
  },
};

export const ShortListSet: Story = {
  name: 'Short list, set and cleared',
  args: { project: 'web' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Stage' }));
    const panel = within(await page().findByRole('dialog', { name: 'Filter by stage' }));
    await userEvent.click(panel.getByRole('combobox', { name: 'Stage' }));
    await userEvent.click(await page().findByRole('option', { name: 'Reviewing' }));
    await userEvent.click(panel.getByRole('button', { name: 'Apply' }));
    await expect(args.onApply).toHaveBeenCalledWith('stage', 'reviewing');
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: 'Clear the project filter' }));
    await expect(args.onApply).toHaveBeenCalledWith('project', '');
    await expect(canvas.getByRole('button', { name: /Stage\s*Reviewing/ })).toBeVisible();
  },
};

export const Phone: Story = {
  name: 'Phone, 375',
  args: { project: 'payments', defaultOpen: true },
  decorators: [
    (Story) => (
      <div style={{ width: 375 }}>
        <Story />
      </div>
    ),
  ],
  play: async () => {
    const dialog = await page().findByRole('dialog', { name: 'Filter by project' });
    const box = dialog.getBoundingClientRect();
    await expect(box.left).toBeGreaterThanOrEqual(0);
    await expect(box.right).toBeLessThanOrEqual(document.documentElement.clientWidth);
    await userEvent.click(within(dialog).getByRole('heading', { name: 'Filter by project' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
  },
};
