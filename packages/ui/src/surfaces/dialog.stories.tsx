import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Button } from '#ui/button/index';
import { Field, TextArea } from '#ui/field/index';
import { Dialog } from './dialog';

type DemoProps = {
  defaultOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: () => void;
};

const Demo = ({ defaultOpen, onOpenChange, onSave }: DemoProps) => (
  <Dialog.Root defaultOpen={defaultOpen} onOpenChange={(open) => onOpenChange(open)}>
    <Dialog.Trigger render={<Button />}>Add a note</Dialog.Trigger>
    <Dialog.Popup>
      <Dialog.Title>Add a note for Review round 2</Dialog.Title>
      <Dialog.Body>
        <Dialog.Description>
          The agent reads this before it starts the next round on PLAT-409.
        </Dialog.Description>
        <Field.Root>
          <Field.Label>Note</Field.Label>
          <TextArea defaultValue="Keep the retry budget at three attempts." />
        </Field.Root>
      </Dialog.Body>
      <Dialog.Footer>
        <Dialog.Close render={<Button variant="secondary" />}>Cancel</Dialog.Close>
        <Dialog.Close render={<Button variant="primary" onClick={onSave} />}>
          Save note
        </Dialog.Close>
      </Dialog.Footer>
    </Dialog.Popup>
  </Dialog.Root>
);

const meta = {
  title: 'Surfaces/Dialog',
  component: Demo,
  args: {
    defaultOpen: false,
    onOpenChange: fn<DemoProps['onOpenChange']>(),
    onSave: fn<DemoProps['onSave']>(),
  },
} satisfies Meta<typeof Demo>;

export default meta;

type Story = StoryObj<typeof meta>;

const page = () => within(document.body);

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Add a note' }));
    const dialog = await page().findByRole('dialog', { name: 'Add a note for Review round 2' });
    await expect(dialog).toHaveAccessibleDescription(/next round on PLAT-409/);
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(true);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
  },
};

export const SaveCloses: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Add a note' }));
    const dialog = await page().findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save note' }));
    await expect(args.onSave).toHaveBeenCalledOnce();
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
  },
};

export const Open: Story = {
  args: { defaultOpen: true },
};
