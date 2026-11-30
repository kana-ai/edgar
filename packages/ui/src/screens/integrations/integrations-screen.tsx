import { Button } from '#ui/button/index';
import type { LoadMoreProps } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { WifiDisconnected01Icon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import { type Remote, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import { AddExtensionPanel } from './panels/add-extension-panel';
import { ExtensionList } from './list/extension-list';
import { ExtensionPanel } from './panels/extension-panel';
import { IntegrationsHeader, ViewerLine } from './integrations-header';
import { IntegrationsSkeleton } from './integrations-skeleton';
import { SetupSteps } from './setup-steps';
import type { AddExtension, Extension, IntegrationsData, SetupStep } from './types';

export type IntegrationsScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person; a Viewer gets statuses without fixes. */
  accountName: string;
  canManage: boolean;
  integrations: Remote<IntegrationsData, 'unavailable'>;
  /** The first-run steps, shown when nothing is connected yet. */
  setup: readonly SetupStep[];
  selectedId?: string | undefined;
  /** Set while the Add an extension panel is open. */
  addition?: AddExtension | undefined;
  /** When the connection drops: the time the statuses are from, e.g. "10:20". */
  lostAt?: string | undefined;
  onSelect: (id: string | undefined) => void;
  onOpenFeeder: (id: string) => void;
  onAction: (id: string, action: string) => void;
  /** Turns a feeder on or off; without it a feeder row shows no switch. */
  onFeeder?: ((id: string, on: boolean) => void) | undefined;
  onCheckAll: () => void;
  onAdd: () => void;
  onCancelAdd: () => void;
  /** Picks the extension to add, by name. */
  onPickExtension: (id: string) => void;
  onCopy: (text: string) => void;
  onSetupStep: (id: string) => void;
  onRetry: () => void;
  onReconnect: () => void;
  /** The next page of extensions, when there is one. */
  more?: LoadMoreProps | undefined;
};

/** Extensions that need someone; a rate limit that clears itself is not counted. */
export const attentionOf = (extensions: readonly Extension[]): number =>
  extensions.filter((e) => e.health.kind === 'problem' && e.health.attention).length;

const Panel = (props: IntegrationsScreenProps & { data: IntegrationsData }) => {
  const { data, addition, selectedId } = props;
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
      canManage={props.canManage}
      onClose={() => {
        props.onSelect(undefined);
      }}
      onAction={props.onAction}
    />
  );
};

const Body = (props: IntegrationsScreenProps) => {
  const { integrations, canManage, lostAt } = props;
  const header = { onCheckAll: props.onCheckAll, onAdd: props.onAdd };
  if (integrations.state === 'loading') {
    return (
      <>
        <IntegrationsHeader meta="Loading" actions={false} {...header} />
        <IntegrationsSkeleton />
      </>
    );
  }
  if (!integrations.result.ok) {
    return (
      <>
        <IntegrationsHeader meta="" actions={false} {...header} />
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
        <IntegrationsHeader meta="Nothing connected yet" actions={false} {...header} />
        <SetupSteps steps={props.setup} onStep={props.onSetupStep} />
      </>
    );
  }
  return (
    <>
      <IntegrationsHeader
        count={data.extensions.length}
        meta={lostAt === undefined ? data.meta : `As of ${lostAt}`}
        actions={canManage}
        checking={data.checking}
        disabled={lostAt !== undefined}
        {...header}
      />
      {canManage ? null : <ViewerLine />}
      <ExtensionList
        extensions={data.extensions}
        selectedId={props.selectedId}
        canManage={canManage}
        stale={lostAt !== undefined}
        onOpen={(id) => {
          const extension = data.extensions.find((e) => e.id === id);
          if (extension?.kind === 'feeder') props.onOpenFeeder(id);
          else props.onSelect(id);
        }}
        onAction={(id, action) => {
          if (action === 'open') props.onSelect(id);
          else props.onAction(id, action);
        }}
        onFeeder={props.onFeeder}
        more={props.more}
      />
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
