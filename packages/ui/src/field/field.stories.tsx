import { expect, fn, userEvent, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { Field } from './field';
import { Input, type InputProps, TextArea } from './input';

const meta = {
  title: 'Primitives/Field',
  component: Input,
  args: {
    placeholder: 'PLAT-409',
    disabled: false,
    onValueChange: fn<NonNullable<InputProps['onValueChange']>>(),
  },
  argTypes: {
    disabled: { control: 'boolean' },
    placeholder: { control: 'text' },
  },
  render: (args) => (
    <Field.Root className="max-w-90" disabled={args.disabled ?? false}>
      <Field.Label>Ticket</Field.Label>
      <Input {...args} />
      <Field.Description>The ticket the agent works on.</Field.Description>
    </Field.Root>
  ),
} satisfies Meta<typeof Input>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const input = within(canvasElement).getByRole('textbox', { name: 'Ticket' });
    await userEvent.type(input, 'API-29');
    await expect(input).toHaveValue('API-29');
    await expect(args.onValueChange).toHaveBeenLastCalledWith('API-29', expect.anything());
  },
};

export const WithValue: Story = {
  args: { defaultValue: 'PLAT-409' },
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByRole('textbox', { name: 'Ticket' });
    await userEvent.clear(input);
    await userEvent.type(input, 'PLAT-418');
    await expect(input).toHaveValue('PLAT-418');
  },
};

export const Disabled: Story = {
  args: { disabled: true, defaultValue: 'PLAT-409' },
  play: async ({ args, canvasElement }) => {
    const input = within(canvasElement).getByRole('textbox', { name: 'Ticket' });
    await expect(input).toBeDisabled();
    await userEvent.type(input, 'x', { pointerEventsCheck: 0 });
    await expect(input).toHaveValue('PLAT-409');
    await expect(args.onValueChange).not.toHaveBeenCalled();
  },
};

export const Invalid: Story = {
  args: { defaultValue: 'PLAT409' },
  render: (args) => (
    <Field.Root className="max-w-90" invalid>
      <Field.Label>Ticket</Field.Label>
      <Input {...args} />
      <Field.Error>Use the ticket id, like PLAT-409.</Field.Error>
    </Field.Root>
  ),
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByRole('textbox', { name: 'Ticket' });
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toHaveAccessibleDescription('Use the ticket id, like PLAT-409.');
  },
};

export const Note: Story = {
  render: (args) => (
    <Field.Root className="max-w-120">
      <Field.Label>Note for the agent</Field.Label>
      <TextArea
        placeholder="Use the staging database in eu-west-1."
        onValueChange={args.onValueChange}
      />
      <Field.Description>Sent with your answer when the run resumes.</Field.Description>
    </Field.Root>
  ),
  play: async ({ args, canvasElement }) => {
    const box = within(canvasElement).getByRole('textbox', { name: 'Note for the agent' });
    await expect(box.tagName).toBe('TEXTAREA');
    await userEvent.type(box, 'Keep the old export path.{enter}Ship behind a flag.');
    await expect(box).toHaveValue('Keep the old export path.\nShip behind a flag.');
    await expect(args.onValueChange).toHaveBeenCalled();
  },
};

export const States: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'Input',
          content: (
            <div className="grid w-full max-w-180 grid-cols-2 gap-6">
              <Field.Root>
                <Field.Label>Empty</Field.Label>
                <Input placeholder="PLAT-409" />
              </Field.Root>
              <Field.Root>
                <Field.Label>Filled</Field.Label>
                <Input defaultValue="Add an audit log export" />
              </Field.Root>
              <Field.Root>
                <Field.Label>With description</Field.Label>
                <Input defaultValue="$12" />
                <Field.Description>Budget for one run.</Field.Description>
              </Field.Root>
              <Field.Root invalid>
                <Field.Label>Error</Field.Label>
                <Input defaultValue="$0" />
                <Field.Error>Set a budget above $0.</Field.Error>
              </Field.Root>
              <Field.Root disabled>
                <Field.Label>Disabled</Field.Label>
                <Input defaultValue="main" />
                <Field.Description>The base branch is set by the repository.</Field.Description>
              </Field.Root>
            </div>
          ),
        },
        {
          title: 'Text area',
          description: 'Grows by dragging; three rows by default.',
          content: (
            <div className="grid w-full max-w-180 grid-cols-2 gap-6">
              <Field.Root>
                <Field.Label>Answer</Field.Label>
                <TextArea placeholder="Use the staging database in eu-west-1." />
              </Field.Root>
              <Field.Root invalid>
                <Field.Label>Answer with error</Field.Label>
                <TextArea defaultValue="" />
                <Field.Error>Write an answer before you resume the run.</Field.Error>
              </Field.Root>
              <Field.Root disabled>
                <Field.Label>Disabled answer</Field.Label>
                <TextArea rows={2} defaultValue="Answered by Ada Park at 09:24." />
              </Field.Root>
            </div>
          ),
        },
      ]}
    />
  ),
};
