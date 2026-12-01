import { FilterRow, type PickChoice, PickFilter } from '#ui/picker/index';
import type { Extension, ExtensionKind, Health } from '#ui/screens/integrations/types';

/** What a group is called, in the order the list shows the groups. */
export const GROUPS = {
  tracker: 'Tracker',
  repository: 'Repositories',
  modelKey: 'Model keys',
  channel: 'Channels',
  feeder: 'Feeders',
  signIn: 'Sign-in',
  other: 'Other',
} as const satisfies Record<ExtensionKind, string>;

export const ORDER: readonly ExtensionKind[] = [
  'tracker',
  'repository',
  'modelKey',
  'channel',
  'feeder',
  'signIn',
  'other',
];

/** A status the Status filter offers: the health without its detail. */
export type HealthStatus = 'healthy' | 'warn' | 'failed' | 'checking' | 'paused';

const STATUSES = {
  healthy: 'Healthy',
  warn: 'Needs a look',
  failed: 'Check failed',
  checking: 'Checking',
  paused: 'Paused',
} as const satisfies Record<HealthStatus, string>;

const STATUS_ORDER: readonly HealthStatus[] = ['failed', 'warn', 'checking', 'paused', 'healthy'];

/** The filters set on the list; a key left out is off. */
export type IntegrationFilters = {
  readonly kind?: ExtensionKind | undefined;
  readonly status?: HealthStatus | undefined;
};

/**
 * Names a health by the filter's status: a problem is failed or needs a look, by its tone.
 * @param health The extension's health.
 * @returns Its status.
 */
export const statusOf = (health: Health): HealthStatus => {
  if (health.kind !== 'problem') return health.kind;
  return health.tone === 'bad' ? 'failed' : 'warn';
};

/**
 * The extensions whose name or line holds the words, of the kind and status set.
 * @param extensions Every extension.
 * @param query The words typed; blank keeps every extension.
 * @param filters The filters set.
 * @returns The extensions kept, in their order.
 */
export const matchExtensions = (
  extensions: readonly Extension[],
  query: string,
  filters: IntegrationFilters,
): readonly Extension[] => {
  const words = query.trim().toLowerCase();
  return extensions.filter(
    (extension) =>
      (words === '' ||
        extension.name.toLowerCase().includes(words) ||
        extension.sub.toLowerCase().includes(words)) &&
      (filters.kind === undefined || extension.kind === filters.kind) &&
      (filters.status === undefined || statusOf(extension.health) === filters.status),
  );
};

/**
 * The tally at the filter row's end: how many extensions, and how many need someone.
 * @param extensions Every extension.
 * @returns "18 extensions · all healthy" or "18 extensions · 2 need a look".
 */
export const integrationsSummary = (extensions: readonly Extension[]): string => {
  const count = `${extensions.length} ${extensions.length === 1 ? 'extension' : 'extensions'}`;
  const problems = extensions.filter((extension) => extension.health.kind === 'problem').length;
  if (problems === 0) return `${count} · all healthy`;
  return `${count} · ${problems} ${problems === 1 ? 'needs' : 'need'} a look`;
};

/**
 * The values one filter offers: each one the extensions have, with how many, in the list's order.
 * @param extensions Every extension.
 * @param order The values in the order to offer them.
 * @param valueOf The value of one extension.
 * @param labels The words for each value.
 * @returns The choices.
 */
const choicesOf = <T extends string>(
  extensions: readonly Extension[],
  order: readonly T[],
  valueOf: (extension: Extension) => T,
  labels: Record<T, string>,
): readonly PickChoice[] =>
  order.flatMap((value) => {
    const count = extensions.filter((extension) => valueOf(extension) === value).length;
    return count === 0 ? [] : [{ value, label: `${labels[value]} · ${count}` }];
  });

const isKind = (value: string): value is ExtensionKind => Object.hasOwn(GROUPS, value);
const isStatus = (value: string): value is HealthStatus => Object.hasOwn(STATUSES, value);

export type IntegrationsFilterBarProps = {
  /** Every extension, for the choices each filter offers and the tally. */
  extensions: readonly Extension[];
  filters: IntegrationFilters;
  onFiltersChange: (filters: IntegrationFilters) => void;
};

/**
 * The Integrations filter row: what an extension does and its status, Clear filters once one is set, and the tally.
 * @param props Every extension, the filters set and their handler.
 * @returns The row.
 */
export const IntegrationsFilterBar = ({
  extensions,
  filters,
  onFiltersChange,
}: IntegrationsFilterBarProps) => (
  <FilterRow
    active={filters.kind !== undefined || filters.status !== undefined}
    onClearAll={() => {
      onFiltersChange({});
    }}
    end={integrationsSummary(extensions)}
    className="shrink-0 px-4 pt-1 pb-2"
  >
    <PickFilter
      label="Kind"
      placeholder="Choose a kind"
      value={filters.kind}
      shown={filters.kind === undefined ? undefined : GROUPS[filters.kind]}
      choices={choicesOf(extensions, ORDER, (extension) => extension.kind, GROUPS)}
      onPick={(kind) => {
        if (isKind(kind)) onFiltersChange({ ...filters, kind });
      }}
      onClear={() => {
        onFiltersChange({ ...filters, kind: undefined });
      }}
    />
    <PickFilter
      label="Status"
      placeholder="Choose a status"
      value={filters.status}
      shown={filters.status === undefined ? undefined : STATUSES[filters.status]}
      choices={choicesOf(
        extensions,
        STATUS_ORDER,
        (extension) => statusOf(extension.health),
        STATUSES,
      )}
      onPick={(status) => {
        if (isStatus(status)) onFiltersChange({ ...filters, status });
      }}
      onClear={() => {
        onFiltersChange({ ...filters, status: undefined });
      }}
    />
  </FilterRow>
);
