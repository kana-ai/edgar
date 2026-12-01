import { Button } from '#ui/button/index';
import { KindTile, Metrics, PropertyList, Table } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Switch } from '#ui/field/index';
import { Icon, PauseCircleIcon, PlayCircleIcon, RssIcon } from '#ui/icon/index';
import { Pagination } from '#ui/navigation/index';
import { PickOne } from '#ui/picker/index';
import { Figure } from '#ui/screens/figures/index';
import {
  Crumb,
  HREF,
  PageHeader,
  ScreenFrame,
  type Remote,
  type ScreenNav,
  useFit,
} from '#ui/screens/frame/index';
import { CodeText } from '#ui/screens/integrations/code-text';
import { HealthChip, TriageChip } from '#ui/screens/integrations/marks';
import type { FeederData } from '#ui/screens/integrations/types';
import { DetailPanel } from '#ui/surfaces/index';
import { useEffect } from 'react';
import { feedColumns } from './feed-columns';
import { FeederSkeleton } from './feeder-skeleton';
import { PauseDialog } from './pause-dialog';

export type FeederScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  feeder: Remote<FeederData, 'unavailable'>;
  selectedItemId?: string | undefined;
  confirmingPause: boolean;
  /** A pause or a resume is on its way: the switch waits for it. */
  switching?: boolean | undefined;
  onConfirmingPauseChange: (open: boolean) => void;
  onSelectItem: (id: string | undefined) => void;
  onPause: (reason: string) => void;
  onResume: () => void;
  onOpenRun: (runId: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onProjectChange: (project: string) => void;
  onRetry: () => void;
};

/** A loaded feeder: what it brought in, what came of each item, and the switch that pauses it, with who paused it and why; Escape closes an open item. */
const LoadedFeeder = (
  props: Omit<FeederScreenProps, 'feeder'> & { readonly feeder: FeederData },
) => {
  const { feeder } = props;
  const [box, fit] = useFit();
  const paused = feeder.paused !== undefined;
  const item = feeder.items.find((i) => i.id === props.selectedItemId);
  const detail =
    props.selectedItemId === undefined ? undefined : feeder.details[props.selectedItemId];
  const runId = detail?.runId;
  const { onSelectItem } = props;
  const closable = item !== undefined;
  useEffect(() => {
    if (!closable) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onSelectItem(undefined);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [closable, onSelectItem]);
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
            tile={
              <KindTile tone="tool">
                <Icon icon={RssIcon} size={14} />
              </KindTile>
            }
            title={item.title}
            sub={detail.sub}
            status={<TriageChip triage={item.triage} />}
          >
            <PropertyList items={detail.properties} />
            {detail.text === '' ? null : (
              <section aria-label="What it said">
                <h3 className="m-0 mb-1 text-meta font-normal text-muted">What it said</h3>
                <p className="m-0 text-body whitespace-pre-line text-text">{detail.text}</p>
              </section>
            )}
            {runId === undefined ? null : (
              <div className="flex gap-2">
                <Button
                  onClick={() => {
                    props.onOpenRun(runId);
                  }}
                >
                  Open run
                </Button>
              </div>
            )}
          </DetailPanel>
        )
      }
    >
      <PageHeader
        end={
          <>
            {feeder.projects.length > 1 ? (
              <PickOne
                label="Project"
                placeholder="Choose a project"
                value={feeder.project}
                options={feeder.projects.map((project) => ({ value: project, label: project }))}
                onValueChange={props.onProjectChange}
              />
            ) : null}
            <span className="flex items-center gap-2 text-body text-text">
              <span className="max-md:sr-only">{paused ? 'Paused' : 'Taking new items'}</span>
              <Switch
                aria-label={`Take new items from ${feeder.name}`}
                checked={!paused}
                disabled={props.switching === true}
                onCheckedChange={(on: boolean) => {
                  if (on) props.onResume();
                  else props.onConfirmingPauseChange(true);
                }}
              />
            </span>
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
      <div
        ref={box}
        className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pt-3 pb-6 max-md:px-4"
      >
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
              <Button
                variant="primary"
                className="-mt-1"
                busy={props.switching === true}
                startIcon={<Icon icon={PlayCircleIcon} size={14} />}
                onClick={props.onResume}
              >
                Resume
              </Button>
            </div>
          )}
        </div>
        <Metrics items={feeder.tiles} />
        {feeder.items.length === 0 ? (
          <StatePage
            size="section"
            className="pt-6"
            figure={<Figure name="basket" label="An empty basket" />}
            title="Nothing came in yet"
          >
            What {feeder.name} brings in for {feeder.project} shows here once it reads something.
          </StatePage>
        ) : (
          <div className="-mx-2.5">
            <Table
              label={`Items from ${feeder.name}`}
              columns={feedColumns(fit)}
              rows={feeder.items}
              rowKey={(r) => r.id}
              selectedKey={props.selectedItemId}
              onSelect={props.onSelectItem}
            />
          </div>
        )}
      </div>
      {feeder.items.length === 0 ? null : (
        <Pagination
          page={feeder.page.index}
          size={feeder.page.size}
          total={feeder.page.total}
          noun={feeder.page.total === 1 ? 'item' : 'items'}
          onPageChange={props.onPageChange}
          onSizeChange={props.onPageSizeChange}
        />
      )}
      <PauseDialog
        name={feeder.name}
        project={feeder.project}
        open={props.confirmingPause}
        onOpenChange={props.onConfirmingPauseChange}
        onPause={props.onPause}
      />
    </ScreenFrame>
  );
};

/** One feeder mount: its skeleton while it loads, a Retry when the server did not answer, else the feeder. */
export const FeederScreen = (props: FeederScreenProps) => {
  const { feeder } = props;
  if (feeder.state === 'loaded' && feeder.result.ok) {
    return <LoadedFeeder {...props} feeder={feeder.result.value} />;
  }
  return (
    <ScreenFrame
      current="integrations"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
    >
      <PageHeader>
        <Crumb parent="Integrations" parentHref={HREF.integrations} current="Feeder" />
      </PageHeader>
      {feeder.state === 'loading' ? (
        <FeederSkeleton />
      ) : (
        <StatePage
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="The feeder didn’t load"
          action={<Button onClick={props.onRetry}>Retry</Button>}
        >
          The server didn’t answer. What the feeder brought in is kept; nothing is lost.
        </StatePage>
      )}
    </ScreenFrame>
  );
};
