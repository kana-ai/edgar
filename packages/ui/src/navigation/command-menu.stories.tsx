import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Button } from '#ui/button/index';
import { StatusChip } from '#ui/data-display/index';
import {
  Analytics01Icon,
  BubbleChatIcon,
  Home01Icon,
  PlayListIcon,
  Rocket01Icon,
  Settings01Icon,
  StopCircleIcon,
} from '#ui/icon/index';
import { type CommandGroup, type CommandItem, CommandMenu } from './command-menu';
import { Kbd } from '#ui/button/index';

const GROUPS: readonly CommandGroup[] = [
  {
    label: 'Waiting on you',
    items: [
      {
        id: 'R-2492',
        label: 'PLAT-409 Retry failed webhooks',
        detail: 'Review round 2',
        icon: PlayListIcon,
        end: <StatusChip state="waiting" />,
      },
      {
        id: 'R-2488',
        label: 'API-29 Rate limit the export endpoint',
        detail: 'Checks',
        icon: PlayListIcon,
        end: <StatusChip state="failed" />,
      },
    ],
  },
  {
    label: 'Go to',
    items: [
      { id: 'home', label: 'Home', icon: Home01Icon },
      { id: 'runs', label: 'Runs', icon: PlayListIcon },
      { id: 'chat', label: 'Chat', icon: BubbleChatIcon },
      { id: 'usage', label: 'Usage', icon: Analytics01Icon },
      { id: 'settings', label: 'Settings', icon: Settings01Icon },
    ],
  },
  {
    label: 'Commands',
    items: [
      {
        id: 'start',
        label: 'Start a run',
        icon: Rocket01Icon,
        end: (
          <>
            <Kbd>⌘</Kbd>
            <Kbd>N</Kbd>
          </>
        ),
      },
      { id: 'stop', label: 'Stop run', detail: 'R-2492', icon: StopCircleIcon },
    ],
  },
];

type DemoProps = {
  groups: readonly CommandGroup[];
  placeholder?: string | undefined;
  note?: string | undefined;
  defaultOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (item: CommandItem) => void;
};

const Demo = ({ groups, placeholder, note, defaultOpen, onOpenChange, onSelect }: DemoProps) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="flex items-center gap-3 text-body text-muted">
      <Button
        onClick={() => {
          setOpen(true);
          onOpenChange(true);
        }}
      >
        Open command menu
      </Button>
      <span className="inline-flex items-center gap-1.5">
        or press <Kbd>⌘K</Kbd> / <Kbd>Ctrl K</Kbd>
      </span>
      <CommandMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          onOpenChange(next);
        }}
        groups={groups}
        onSelect={onSelect}
        placeholder={placeholder}
        note={note}
      />
    </div>
  );
};

const meta = {
  title: 'Navigation/Command menu',
  component: Demo,
  args: {
    groups: GROUPS,
    defaultOpen: false,
    onOpenChange: fn<DemoProps['onOpenChange']>(),
    onSelect: fn<DemoProps['onSelect']>(),
  },
  argTypes: { groups: { control: false } },
} satisfies Meta<typeof Demo>;

export default meta;

type Story = StoryObj<typeof meta>;

const page = () => within(document.body);

/** Clicks into the field first: an unfocused browser window skips the dialog's initial focus. */
const search = async (dialog: HTMLElement, text: string) => {
  await userEvent.click(within(dialog).getByRole('combobox', { name: 'Search' }));
  await userEvent.keyboard(text);
};

export const OpenWithShortcut: Story = {
  play: async ({ args }) => {
    await userEvent.keyboard('{Meta>}k{/Meta}');
    const dialog = await page().findByRole('dialog', { name: 'Command menu' });
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(true);
    await search(dialog, 'API');
    await waitFor(() =>
      expect(within(dialog).queryByRole('option', { name: /PLAT-409/ })).toBeNull(),
    );
    await expect(within(dialog).getByRole('option', { name: /API-29/ })).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    await expect(args.onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'R-2488' }));
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
  },
};

export const OpenFromButton: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open command menu' }));
    const dialog = await page().findByRole('dialog', { name: 'Command menu' });
    await search(dialog, 'zzz');
    await waitFor(() => expect(within(dialog).queryAllByRole('option')).toHaveLength(0));
    await expect(within(dialog).getByRole('status')).toHaveTextContent('No matches');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    await expect(args.onSelect).not.toHaveBeenCalled();
  },
};

export const CtrlKTogglesClosed: Story = {
  args: { defaultOpen: true },
  play: async ({ args }) => {
    await page().findByRole('dialog', { name: 'Command menu' });
    await userEvent.keyboard('{Control>}k{/Control}');
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
  },
};

export const Open: Story = {
  args: { defaultOpen: true, placeholder: 'Search runs, tickets and commands' },
};

/** A lookup that did not answer says so above the results, so its missing items never read as none. */
export const LookupFailed: Story = {
  args: {
    defaultOpen: true,
    note: 'Run search didn’t answer. Pages still work; try again in a moment.',
  },
  play: async () => {
    const dialog = await page().findByRole('dialog', { name: 'Command menu' });
    await expect(
      within(dialog).getByText(
        'Run search didn’t answer. Pages still work; try again in a moment.',
      ),
    ).toBeVisible();
  },
};
