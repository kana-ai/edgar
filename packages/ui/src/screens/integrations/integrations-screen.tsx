import { useEffect, useState } from 'react';
import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { WifiDisconnected01Icon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import { type Remote, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import { AddExtensionPanel } from './panels/add-extension-panel';
import {
  type IntegrationFilters,
  IntegrationsFilterBar,
  matchExtensions,
} from './list/extension-filters';
import { ExtensionList } from './list/extension-list';
import { ExtensionPanel } from './panels/extension-panel';
import { IntegrationsHeader } from './integrations-header';
import { IntegrationsSkeleton } from './integrations-skeleton';
import { SetupSteps } from './setup-steps';
import type { AddExtension, Extension, IntegrationsData, SetupStep } from './types';

export type IntegrationsScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  integrations: Remote<IntegrationsData, 'unavailable'>;
  /** The first-run steps, shown when nothing is connected yet. */
  setup: readonly SetupStep[];
  selectedId?: string | undefined;
  /** Set while the Add an extension panel is open. */
  addition?: AddExtension | undefined;
  /** When the connection drops: the time the statuses are from, e.g. "10:20". */
  lostAt?: string | undefined;
  /** Opens a row's panel, or closes it with undefined; Escape closes it too. */
  onSelect: (id: string | undefined) => void;
  onAction: (id: string, action: string) => void;
  onCheckAll: () => void;
  onAdd: () => void;
  onCancelAdd: () => void;
  /** Picks the extension to add, by name. */
  onPickExtension: (id: string) => void;
  onCopy: (text: string) => void;
  onSetupStep: (id: string) => void;
  onRetry: () => void;
  onReconnect: () => void;
};

/** Extensions that need someone; a rate limit that clears itself is not counted. */
export const attentionOf = (extensions: readonly Extension[]): number =>
  extensions.filter((e) => e.health.kind === 'problem' && e.health.attention).length;

const Panel = (props: IntegrationsScreenProps & { data: IntegrationsData }) => {
  const { data, addition, selectedId, onSelect } = props;
  const open = addition === undefined && selectedId !== undefined;
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onSelect(undefined);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onSelect]);
  if (addition !== undefined) {
    return (
      <AddExtensionPanel
        addition={addition}
        onCancel={props.onCancelAdd}
        onPick={props.onPickExtension}
        onCheck={props.onCheckAll}
        onCopy={props.onCopy}
      />
    );
  }
  const extension = data.extensions.find((e) => e.id === selectedId);
  const detail = selectedId === undefined ? undefined : data.details[selectedId];
  if (extension === undefined || detail === undefined) return null;
  return (
    <ExtensionPanel
      extension={extension}
      detail={detail}
      canManage
      onClose={() => {
        props.onSelect(undefined);
      }}
      onAction={props.onAction}
    />
  );
};

const NoMatch = ({ query, onClear }: { query: string; onClear: () => void }) => (
  <StatePage
    className="pt-25"
    figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
    title={query === '' ? 'No extension matches these filters' : `No extension matches “${query}”`}
    action={<Button onClick={onClear}>Show every extension</Button>}
  >
    {query === ''
      ? 'Clear the filters to see every extension.'
      : 'Search covers each extension’s name, mount id and what it provides.'}
  </StatePage>
);

const Body = (props: IntegrationsScreenProps) => {
  const { integrations, lostAt } = props;
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<IntegrationFilters>({});
  const header = { onCheckAll: props.onCheckAll, onAdd: props.onAdd };
  if (integrations.state === 'loading') {
    return (
      <>
        <IntegrationsHeader actions={false} {...header} />
        <IntegrationsSkeleton />
      </>
    );
  }
  if (!integrations.result.ok) {
    return (
      <>
        <IntegrationsHeader actions={false} {...header} />
        <StatePage
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="Integrations didn’t load"
          action={<Button onClick={props.onRetry}>Retry</Button>}
        >
          The server didn’t answer. Extensions keep working, and edgar doctor still checks them from
          the CLI.
        </StatePage>
      </>
    );
  }
  const data = integrations.result.value;
  if (data.extensions.length === 0) {
    return (
      <>
        <IntegrationsHeader actions={false} {...header} />
        <SetupSteps steps={props.setup} onStep={props.onSetupStep} />
      </>
    );
  }
  const shown = matchExtensions(data.extensions, query, filters);
  return (
    <>
      <IntegrationsHeader
        count={data.extensions.length}
        query={query}
        onQueryChange={setQuery}
        actions
        checking={data.checking}
        disabled={lostAt !== undefined}
        {...header}
      />
      <IntegrationsFilterBar
        extensions={data.extensions}
        filters={filters}
        onFiltersChange={setFilters}
      />
      {shown.length === 0 ? (
        <NoMatch
          query={query.trim()}
          onClear={() => {
            setQuery('');
            setFilters({});
          }}
        />
      ) : (
        <ExtensionList
          extensions={shown}
          selectedId={props.selectedId}
          stale={lostAt !== undefined}
          onOpen={props.onSelect}
          onAction={props.onAction}
        />
      )}
    </>
  );
};

/** Each extension from edgar.config.ts with its live status and one fix; first-run setup when empty. */
export const IntegrationsScreen = (props: IntegrationsScreenProps) => {
  const loaded =
    props.integrations.state === 'loaded' && props.integrations.result.ok
      ? props.integrations.result.value
      : undefined;
  return (
    <ScreenFrame
      current="integrations"
      waitingCount={props.waitingCount}
      attentionCount={loaded === undefined ? 0 : attentionOf(loaded.extensions)}
      accountName={props.accountName}
      nav={props.nav}
      notice={
        props.lostAt === undefined
          ? undefined
          : {
              status: 'warning',
              icon: WifiDisconnected01Icon,
              message: (
                <>
                  <b>Connection lost.</b> Retrying in 4 s. Statuses below are from {props.lostAt}{' '}
                  and may be out of date.
                </>
              ),
              action: { label: 'Retry now', onClick: props.onReconnect },
            }
      }
      detail={
        loaded === undefined || props.lostAt !== undefined ? undefined : (
          <Panel {...props} data={loaded} />
        )
      }
    >
      <Body {...props} />
    </ScreenFrame>
  );
};
