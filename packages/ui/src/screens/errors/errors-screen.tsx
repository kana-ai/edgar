import { useEffect } from 'react';
import { Button } from '#ui/button/index';
import { KindTile, PropertyList, Table } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Bug01Icon, Icon } from '#ui/icon/index';
import { Pagination } from '#ui/navigation/index';
import { FilterRow, PickFilter } from '#ui/picker/index';
import { Figure } from '#ui/screens/figures/index';
import {
  PageHeader,
  type Remote,
  ScreenFrame,
  type ScreenNav,
  useFit,
} from '#ui/screens/frame/index';
import { TriageChip } from '#ui/screens/integrations/marks';
import { WhatItSaid } from '#ui/screens/integrations/said';
import { DetailPanel } from '#ui/surfaces/index';
import { errorColumns } from './error-columns';
import { ErrorsSkeleton } from './errors-skeleton';
import type { ErrorFilters, ErrorsData } from './types';

export type ErrorsScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  errors: Remote<ErrorsData, 'unavailable'>;
  selectedId?: string | undefined;
  onSelect: (id: string | undefined) => void;
  onOpenRun: (runId: string) => void;
  onFiltersChange: (filters: ErrorFilters) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onRetry: () => void;
};

type LoadedProps = Omit<ErrorsScreenProps, 'errors'> & { readonly errors: ErrorsData };

/**
 * The panel behind the error picked: how often and when it was seen, what its newest sighting said, and its run.
 * @param props The page and the handlers.
 * @returns The panel, or undefined when no error is picked.
 */
const panelOf = ({ errors, selectedId, onSelect, onOpenRun }: LoadedProps) => {
  const row = errors.rows.find((r) => r.id === selectedId);
  const detail = selectedId === undefined ? undefined : errors.details[selectedId];
  if (row === undefined || detail === undefined) return undefined;
  const { runId } = detail;
  return (
    <DetailPanel
      open
      onClose={() => {
        onSelect(undefined);
      }}
      label="Error details"
      tile={
        <KindTile tone="tool">
          <Icon icon={Bug01Icon} size={14} />
        </KindTile>
      }
      title={row.title}
      sub={detail.sub}
      status={<TriageChip triage={row.triage} />}
    >
      <PropertyList items={detail.properties} />
      {runId === undefined ? null : (
        <div className="flex gap-2">
          <Button
            onClick={() => {
              onOpenRun(runId);
            }}
          >
            Open run
          </Button>
        </div>
      )}
      <WhatItSaid text={detail.text} time={detail.time} />
    </DetailPanel>
  );
};

/**
 * The Errors filter row: the log feeder and the project, Clear filters once one is set, and how many kinds of error the filters keep.
 * @param props The page and the filters' handler.
 * @returns The row.
 */
const ErrorsFilterBar = ({ errors, onFiltersChange }: LoadedProps) => {
  const { filters } = errors;
  const choices = (values: readonly string[]) => values.map((value) => ({ value, label: value }));
  const total = errors.page.total;
  return (
    <FilterRow
      active={filters.source !== undefined || filters.project !== undefined}
      onClearAll={() => {
        onFiltersChange({});
      }}
      end={`${total.toLocaleString('en-US')} ${total === 1 ? 'kind of error' : 'kinds of error'}`}
      className="shrink-0 px-6 pt-1 pb-2 max-md:px-4"
    >
      <PickFilter
        label="Source"
        placeholder="Choose a log feeder"
        value={filters.source}
        choices={choices(errors.sources)}
        onPick={(source) => {
          onFiltersChange({ ...filters, source });
        }}
        onClear={() => {
          onFiltersChange({ ...filters, source: undefined });
        }}
      />
      <PickFilter
        label="Project"
        placeholder="Choose a project"
        value={filters.project}
        choices={choices(errors.projects)}
        onPick={(project) => {
          onFiltersChange({ ...filters, project });
        }}
        onClear={() => {
          onFiltersChange({ ...filters, project: undefined });
        }}
      />
    </FilterRow>
  );
};

/**
 * What shows when no error is on the page: none matches the filters set, or none came in yet.
 * @param props The page and the filters' handler.
 * @returns The state page.
 */
const NoErrors = ({ errors, onFiltersChange }: LoadedProps) =>
  errors.filters.source !== undefined || errors.filters.project !== undefined ? (
    <StatePage
      size="section"
      heading="h2"
      className="pt-6"
      figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
      title="No errors match these filters"
      action={
        <Button
          onClick={() => {
            onFiltersChange({});
          }}
        >
          Clear filters
        </Button>
      }
    >
      Try another log feeder or project.
    </StatePage>
  ) : (
    <StatePage
      size="section"
      heading="h2"
      className="pt-6"
      figure={<Figure name="loupe" label="A magnifying glass over nothing" />}
      title="No errors yet"
    >
      Errors a log feeder brings in show here, one row for each kind, with what EDGAR did about it.
    </StatePage>
  );

/**
 * The page's title, with how many kinds of error there are once known.
 * @param props The count, left out while loading.
 * @returns The header.
 */
const ErrorsHeader = ({ total }: { total?: number | undefined }) => (
  <PageHeader>
    <h1 className="m-0 flex items-center gap-1.5 text-body font-medium text-ink">
      Errors
      {total === undefined ? null : (
        <span className="text-meta font-normal text-muted tabular-nums">
          {total.toLocaleString('en-US')}
        </span>
      )}
    </h1>
  </PageHeader>
);

/** The errors log feeders brought in, newest sighting first, with what EDGAR did about each; Escape closes an open error. */
const LoadedErrors = (props: LoadedProps) => {
  const { errors, selectedId, onSelect } = props;
  const [box, fit] = useFit();
  const open = errors.rows.some((row) => row.id === selectedId);
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onSelect(undefined);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onSelect]);
  return (
    <ScreenFrame
      current="errors"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      detail={panelOf(props)}
    >
      <ErrorsHeader total={errors.page.total} />
      <ErrorsFilterBar {...props} />
      <div ref={box} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 max-md:px-4">
        {errors.rows.length === 0 ? (
          <NoErrors {...props} />
        ) : (
          <div className="-mx-2.5">
            <Table
              label="Errors"
              columns={errorColumns(fit)}
              rows={errors.rows}
              rowKey={(r) => r.id}
              selectedKey={selectedId}
              onSelect={onSelect}
            />
          </div>
        )}
      </div>
      {errors.rows.length === 0 ? null : (
        <Pagination
          page={errors.page.index}
          size={errors.page.size}
          total={errors.page.total}
          noun={errors.page.total === 1 ? 'kind of error' : 'kinds of error'}
          onPageChange={props.onPageChange}
          onSizeChange={props.onPageSizeChange}
        />
      )}
    </ScreenFrame>
  );
};

/** The Errors page: its skeleton while it loads, a Retry when the server did not answer, else the errors. */
export const ErrorsScreen = (props: ErrorsScreenProps) => {
  const { errors } = props;
  if (errors.state === 'loaded' && errors.result.ok) {
    return <LoadedErrors {...props} errors={errors.result.value} />;
  }
  return (
    <ScreenFrame
      current="errors"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
    >
      <ErrorsHeader />
      {errors.state === 'loading' ? (
        <ErrorsSkeleton />
      ) : (
        <StatePage
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="Errors didn’t load"
          action={<Button onClick={props.onRetry}>Retry</Button>}
        >
          The server didn’t answer. What log feeders brought in is kept; nothing is lost.
        </StatePage>
      )}
    </ScreenFrame>
  );
};
