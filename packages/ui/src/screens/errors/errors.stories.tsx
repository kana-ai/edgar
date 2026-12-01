import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { ERRORS, LONG_LOG, logScrollsAlone, storyNav } from '#ui/screens/fixtures/index';
import { ErrorsScreen, type ErrorsScreenProps } from './errors-screen';
import type { ErrorsData } from './types';

const loaded = (value: ErrorsData): ErrorsScreenProps['errors'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

/** A phone's window, as Settings draws it. */
const PHONE = {
  layout: 'fullscreen',
  viewport: {
    options: {
      phone: { name: 'Phone, 390', styles: { width: '390px', height: '844px' }, type: 'mobile' },
    },
  },
};

/** Keeps the open error in the story. */
const ErrorsStateful = (props: ErrorsScreenProps) => {
  const [selectedId, setSelectedId] = useState(props.selectedId);
  return (
    <ErrorsScreen
      {...props}
      selectedId={selectedId}
      onSelect={(id) => {
        setSelectedId(id);
        props.onSelect(id);
      }}
    />
  );
};

const meta = {
  title: 'Screens/Errors',
  component: ErrorsScreen,
  parameters: { layout: 'fullscreen' },
  render: (args) => <ErrorsStateful {...args} />,
  args: {
    nav: storyNav(),
    waitingCount: 4,
    accountName: 'Ada Park',
    errors: loaded(ERRORS),
    onSelect: fn<ErrorsScreenProps['onSelect']>(),
    onOpenRun: fn<ErrorsScreenProps['onOpenRun']>(),
    onFiltersChange: fn<ErrorsScreenProps['onFiltersChange']>(),
    onPageChange: fn<ErrorsScreenProps['onPageChange']>(),
    onPageSizeChange: fn<ErrorsScreenProps['onPageSizeChange']>(),
    onRetry: fn<ErrorsScreenProps['onRetry']>(),
  },
} satisfies Meta<typeof ErrorsScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * Opens a panel by its label once it has faded in.
 * @param canvasElement The story's root.
 * @returns The panel's queries.
 */
const panelOf = async (canvasElement: HTMLElement) => {
  const panel = await within(canvasElement).findByRole('complementary', { name: 'Error details' });
  await waitFor(() => expect(panel).toBeVisible());
  return within(panel);
};

/** Each kind of error with how often and when it was seen and what EDGAR did; a row opens its panel, its sample reads as a searchable log where Escape only closes the search, Open run opens its run, and Escape closes the panel. */
export const Errors: Story = {
  name: 'Errors and what EDGAR did',
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('link', { name: /^Errors/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(canvas.getByText('1,204')).toBeVisible();
    await expect(canvas.getByText('25 kinds of error')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /TypeError: Cannot read/ }));
    await expect(args.onSelect).toHaveBeenCalledWith('error-session');
    const panel = await panelOf(canvasElement);
    await expect(panel.getByText('1,204 times in 3 incidents')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Search' }));
    await userEvent.type(panel.getByRole('searchbox', { name: 'Search the log' }), 'sessionOf');
    await userEvent.keyboard('{Escape}');
    await expect(panel.queryByRole('searchbox', { name: 'Search the log' })).toBeNull();
    await expect(canvas.getByRole('complementary', { name: 'Error details' })).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Open run' }));
    await expect(args.onOpenRun).toHaveBeenCalledWith('0193a4f2-5b7e-7c41-9a6d-2f8e1c3b4a50');
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(canvas.queryByRole('complementary', { name: 'Error details' })).toBeNull(),
    );
    await userEvent.click(canvas.getByRole('button', { name: 'Previous page' }));
    await expect(args.onPageChange).toHaveBeenCalledWith(2);
  },
};

/** The Source and Project pills set a filter each, and Clear filters drops both. */
export const Filtered: Story = {
  name: 'Errors filtered',
  globals: { colorScheme: 'dark' },
  args: { errors: loaded({ ...ERRORS, filters: { project: 'acme' } }) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('button', { name: /^Source/ }));
    await userEvent.click(await body.findByRole('combobox', { name: 'Source' }));
    await userEvent.click(await body.findByRole('option', { name: 'docker' }));
    await userEvent.click(body.getByRole('button', { name: 'Apply' }));
    await expect(args.onFiltersChange).toHaveBeenCalledWith({ project: 'acme', source: 'docker' });
    await waitFor(() => expect(body.queryByRole('button', { name: 'Apply' })).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(args.onFiltersChange).toHaveBeenLastCalledWith({});
  },
};

/** An error that started no run has no Open run button. */
export const WithoutRun: Story = {
  name: 'An error with no run',
  args: { selectedId: 'error-cdn' },
  play: async ({ canvasElement }) => {
    const panel = await panelOf(canvasElement);
    await expect(panel.getByText('Closed')).toBeVisible();
    await expect(panel.queryByRole('button', { name: 'Open run' })).toBeNull();
    await expect(panel.getByText('What it said')).toBeVisible();
  },
};

const none = { ...ERRORS, rows: [], details: {}, page: { index: 1, size: 10, total: 0 } };

/** Before any log feeder brought an error in, the page draws its figure, with no table or pager. */
export const Empty: Story = {
  name: 'No errors yet',
  args: { errors: loaded(none) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('No errors yet')).toBeVisible();
    await expect(canvas.queryByRole('table')).toBeNull();
    await expect(canvas.queryByRole('navigation', { name: 'Pages' })).toBeNull();
  },
};

/** Filters that keep nothing offer to clear them. */
export const NoMatch: Story = {
  name: 'No errors match',
  globals: { colorScheme: 'dark' },
  args: { errors: loaded({ ...none, filters: { source: 'docker' } }) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('No errors match these filters')).toBeVisible();
    const [, inPage] = canvas.getAllByRole('button', { name: 'Clear filters' });
    if (inPage === undefined) throw new Error('the empty page offers no Clear filters');
    await userEvent.click(inPage);
    await expect(args.onFiltersChange).toHaveBeenCalledWith({});
  },
};

/** While it loads, the page draws its own skeleton. */
export const Loading: Story = {
  args: { errors: { state: 'loading' } },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('status', { name: 'Loading errors' }),
    ).toBeVisible();
  },
};

/** When the server does not answer, the page offers Retry. */
export const Failed: Story = {
  name: 'Errors did not load',
  globals: { colorScheme: 'dark' },
  args: { errors: { state: 'loaded', result: { ok: false, error: 'unavailable' } } },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Errors didn’t load')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
  },
};

/** On a phone the table keeps each error and what EDGAR did, and nothing runs past the screen. */
export const Phone: Story = {
  name: 'Errors, phone, 390',
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  args: { nav: storyNav({ collapsed: true }) },
  play: async ({ canvasElement }) => {
    await expect(window.innerWidth).toBe(390);
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Error',
      'What EDGAR did',
    ]);
    for (const element of canvasElement.querySelectorAll('header *, main button, main input')) {
      const box = element.getBoundingClientRect();
      if (box.width > 0) await expect(Math.round(box.right)).toBeLessThanOrEqual(390);
    }
  },
};

const longError = {
  ...ERRORS,
  details: {
    ...ERRORS.details,
    'error-session': {
      sub: 'acme · google-cloud-logging · last seen 10:21',
      properties: [{ label: 'Seen', value: '1,204 times in 3 incidents' }],
      text: LONG_LOG,
      time: '10:21',
      runId: '0193a4f2-5b7e-7c41-9a6d-2f8e1c3b4a50',
    },
  },
};

/** On a phone an open error's long log scrolls on its own: the panel stays put and nothing scrolls sideways. */
export const PhoneOpen: Story = {
  name: 'Errors, phone, 390, a long log open',
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  args: {
    nav: storyNav({ collapsed: true }),
    errors: loaded(longError),
    selectedId: 'error-session',
  },
  play: async ({ canvasElement }) => {
    await logScrollsAlone(canvasElement, 'Error details');
  },
};
