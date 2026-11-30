import { expect, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { Figure } from './figure';

const meta = {
  title: 'Screens/State pages',
  component: StatePage,
  args: { size: 'page', title: '', children: '' },
  argTypes: { figure: { control: false }, action: { control: false } },
} satisfies Meta<typeof StatePage>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A page that does not exist: the query that found nothing, and the way back to its list. */
export const NotFound: Story = {
  args: {
    figure: <Figure name="query" label="A query that found nothing" />,
    title: 'No run ACME-999',
    children: 'It may have been removed, or the link has a typo.',
    action: <Button>Open Runs</Button>,
  },
};

/** A page whose data did not load: the pulled plug, and Retry. */
export const DidNotLoad: Story = {
  args: {
    figure: <Figure name="plug" label="A plug pulled from its socket" />,
    title: 'This run didn’t load',
    children: 'The server did not answer. Nothing was changed.',
    action: <Button>Retry</Button>,
  },
};

/** A page the person may not open: the locked door, and the link to send to an admin. */
export const NoAccess: Story = {
  args: {
    figure: <Figure name="door" label="A locked door in its frame" />,
    title: 'You have no access to this run',
    children: 'Ask an admin of web-app to add you.',
    action: <Button>Copy the link</Button>,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('img', { name: 'A locked door in its frame' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Copy the link' })).toBeEnabled();
  },
};
