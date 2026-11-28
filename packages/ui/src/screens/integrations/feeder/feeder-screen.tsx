import { Button } from '#ui/button/index';
import { KindTile, Metrics, PropertyList, Table } from '#ui/data-display/index';
import { Switch } from '#ui/field/index';
import {
  Bug01Icon,
  Icon,
  MoreHorizontalIcon,
  PauseCircleIcon,
  PlayCircleIcon,
} from '#ui/icon/index';
import { Crumb, HREF, PageHeader, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import { DetailPanel } from '#ui/surfaces/index';
import { CodeText } from '#ui/screens/integrations/code-text';
import { HealthChip, TriageChip } from '#ui/screens/integrations/marks';
import type { FeederData } from '#ui/screens/integrations/types';
import { FEED_COLUMNS } from './feed-columns';
import { PauseDialog } from './pause-dialog';

export type FeederScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  canManage: boolean;
  feeder: FeederData;
  selectedItemId?: string | undefined;
  confirmingPause: boolean;
  onConfirmingPauseChange: (open: boolean) => void;
  onSelectItem: (id: string | undefined) => void;
  onPause: (reason: string) => void;
  onResume: () => void;
  onChangeDecision: (id: string) => void;
  onOpenRun: (id: string) => void;
  onMore: () => void;
};

const MUTED = 'text-meta text-muted';

export const FeederScreen = (props: FeederScreenProps) => {
  const { feeder, canManage } = props;
  const paused = feeder.paused !== undefined;
  const item = feeder.items.find((i) => i.id === props.selectedItemId);
  const detail =
    props.selectedItemId === undefined ? undefined : feeder.details[props.selectedItemId];
  return (
    <ScreenFrame
      current="integrations"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      detail={
        item === undefined || detail === undefined ? undefined : (
          <DetailPanel
            open
            onClose={() => {
              props.onSelectItem(undefined);
            }}
            label="Item details"
            className="w-95"
            tile={
              <KindTile tone="tool">
                <Icon icon={Bug01Icon} size={14} />
              </KindTile>
            }
            title={item.title}
            sub={detail.sub}
            status={<TriageChip triage={item.triage} />}
          >
            <PropertyList items={detail.properties} />
            <section aria-label="Why">
              <h3 className="m-0 mb-1 text-meta font-normal text-muted">Why</h3>
              <p className="m-0 text-body text-text">{detail.why}</p>
            </section>
            <section aria-label="Also matched">
              <h3 className="m-0 mb-1 text-meta font-normal text-muted">Also matched</h3>
              <ul className="m-0 list-none p-0">
                {detail.alsoMatched.map((m) => (
                  <li key={m.text} className="flex h-6 items-center gap-2 text-body text-ink">
                    <span aria-hidden="true" className="size-0.75 rounded-full bg-faint" />
                    <span className="flex-1 truncate">{m.text}</span>
                    <span className={MUTED}>{m.time}</span>
                  </li>
                ))}
              </ul>
            </section>
            {canManage ? (
              <div className="flex gap-2">
                <Button
                  onClick={() => {
                    props.onChangeDecision(item.id);
                  }}
                >
                  Change decision
                </Button>
                <Button
                  onClick={() => {
                    props.onOpenRun(item.id);
                  }}
                >
                  Open run
                </Button>
              </div>
            ) : null}
          </DetailPanel>
        )
      }
    >
      <PageHeader
        end={
          <>
            <span className="me-1.5 flex items-center gap-2 text-body text-text">
              {paused ? 'Paused' : 'Taking new items'}
              <Switch
                aria-label={`Take new items from ${feeder.name}`}
                checked={!paused}
                disabled={!canManage}
                onCheckedChange={(on: boolean) => {
                  if (on) props.onResume();
                  else props.onConfirmingPauseChange(true);
                }}
              />
            </span>
            <Button
              variant="quiet"
              iconOnly={{ label: 'More actions' }}
              startIcon={<Icon icon={MoreHorizontalIcon} size={16} className="text-muted" />}
              onClick={props.onMore}
            />
          </>
        }
      >
        <Crumb
          parent="Integrations"
          parentHref={HREF.integrations}
          current={feeder.name}
          after={<HealthChip health={{ kind: paused ? 'paused' : 'healthy' }} />}
        />
      </PageHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pt-3 pb-6">
        <div>
          <p className="m-0 text-meta text-muted">
            <b className="font-medium text-ink">Feeder</b> · <CodeText text={feeder.meta} />
          </p>
          <h2 className="m-0 mt-1 text-[22px] leading-7.5 font-medium tracking-[-0.02em] text-ink">
            {feeder.title}
          </h2>
          {feeder.paused === undefined ? null : (
            <div className="mt-3 flex items-start gap-2 text-body text-ink">
              <Icon icon={PauseCircleIcon} size={16} className="mt-0.5 shrink-0 text-muted" />
              <p className="m-0 flex-1">{feeder.paused}</p>
              {canManage ? (
                <Button
                  variant="primary"
                  className="-mt-1"
                  startIcon={<Icon icon={PlayCircleIcon} size={14} />}
                  onClick={props.onResume}
                >
                  Resume
                </Button>
              ) : null}
            </div>
          )}
        </div>
        <Metrics items={feeder.tiles} />
        <div className="-mx-2.5">
          <Table
            label={`Items from ${feeder.name}`}
            columns={FEED_COLUMNS}
            rows={feeder.items}
            rowKey={(r) => r.id}
            selectedKey={props.selectedItemId}
            onSelect={props.onSelectItem}
          />
        </div>
        <p className="m-0 text-meta text-muted">{feeder.footnote}</p>
      </div>
      <PauseDialog
        name={feeder.name}
        open={props.confirmingPause}
        onOpenChange={props.onConfirmingPauseChange}
        onPause={props.onPause}
      />
    </ScreenFrame>
  );
};
