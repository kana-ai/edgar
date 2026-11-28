import { Button } from '#ui/button/index';
import { type Column, Table } from '#ui/data-display/index';
import { Bug01Icon } from '#ui/icon/index';
import type { NavGroup } from '#ui/navigation/index';
import { PageHeader, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import { CodeText } from './code-text';
import { TriageChip } from './marks';
import type { ErrorRow, ErrorsData } from './types';

export type ErrorsScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  errors: ErrorsData;
  onOpenError: (id: string) => void;
  onOpenInSentry: () => void;
};

/** The sidebar group the Sentry extension adds, under its own name. */
export const sentryGroup = (count: number): NavGroup => ({
  label: 'Sentry',
  items: [
    {
      id: 'sentry-errors',
      label: 'Errors',
      href: '/sentry/errors',
      icon: Bug01Icon,
      count: { value: count, meaning: 'errors' },
    },
  ],
});

const NUMBER = new Intl.NumberFormat('en-US');

const columns: readonly Column<ErrorRow>[] = [
  {
    id: 'error',
    header: 'Error',
    primary: true,
    cell: (r) => (
      <span className="block py-1.5">
        <span className="block truncate text-body text-ink">{r.title}</span>
        <span className="block truncate font-mono text-meta text-muted">{r.file}</span>
      </span>
    ),
  },
  {
    id: 'events',
    header: 'Events',
    width: '82px',
    align: 'end',
    cell: (r) => NUMBER.format(r.events),
  },
  {
    id: 'users',
    header: 'Users',
    width: '66px',
    align: 'end',
    cell: (r) => NUMBER.format(r.users),
  },
  {
    id: 'seen',
    header: 'Last seen',
    width: '102px',
    cell: (r) => <span className="text-meta text-muted">{r.lastSeen}</span>,
  },
  { id: 'triage', header: 'Triage', width: '178px', cell: (r) => <TriageChip triage={r.triage} /> },
];

/** A screen an extension adds: Sentry's errors, each with what triage did, under Sentry in the sidebar. */
export const ErrorsScreen = ({
  nav,
  waitingCount,
  accountName,
  errors,
  onOpenError,
  onOpenInSentry,
}: ErrorsScreenProps) => (
  <ScreenFrame
    current="sentry-errors"
    waitingCount={waitingCount}
    accountName={accountName}
    extensions={[sentryGroup(errors.rows.length)]}
    nav={nav}
  >
    <PageHeader
      end={
        <>
          <span className="me-1.5 text-meta text-muted">{errors.meta}</span>
          <Button onClick={onOpenInSentry}>Open in Sentry</Button>
        </>
      }
    >
      <h1 className="m-0 flex items-center gap-1.5 text-body font-medium text-ink">
        Errors
        <span className="text-meta font-normal text-muted">{errors.rows.length}</span>
      </h1>
    </PageHeader>
    <div className="min-h-0 flex-1 overflow-y-auto px-4.5">
      <Table
        label="Errors"
        columns={columns}
        rows={errors.rows}
        rowKey={(r) => r.id}
        onSelect={onOpenError}
      />
    </div>
    <footer className="flex h-10 shrink-0 items-center px-4.5 text-meta text-muted">
      <span>
        <CodeText text="A screen added by `@edgar/sentry` in edgar.config.ts. Remove the extension and it leaves the sidebar." />
      </span>
    </footer>
  </ScreenFrame>
);
