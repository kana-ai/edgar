import type { ReactNode } from 'react';
import { Button, type ButtonVariant } from '#ui/button/index';
import { StatusChip } from '#ui/data-display/index';
import {
  HistoryIcon,
  Icon,
  type IconSvgElement,
  RefreshIcon,
  RepeatIcon,
  Share08Icon,
  SidebarRightIcon,
  StopCircleIcon,
} from '#ui/icon/index';
import { Crumb, HREF, PageHeader } from '#ui/screens/frame/index';
import { Menu } from '#ui/surfaces/index';
import type { RetryChoice, RunAction, RunPage } from './types';

type RunHandlers = {
  onStop: () => void;
  onShare: () => void;
  onRerun: () => void;
  onRetry: (stage: number) => void;
  onResume: () => void;
  onCancel: () => void;
  /** Opens the panel that lists every run of this ticket. */
  onHistory: () => void;
};

type Look = { label: string; variant: ButtonVariant; icon?: IconSvgElement | undefined };

const LOOK = {
  stop: { label: 'Stop', variant: 'secondary', icon: StopCircleIcon },
  share: { label: 'Share', variant: 'secondary', icon: Share08Icon },
  rerun: { label: 'Re-run', variant: 'secondary', icon: RepeatIcon },
  retry: { label: 'Retry', variant: 'primary', icon: RefreshIcon },
  resume: { label: 'Resume', variant: 'primary' },
  cancel: { label: 'Cancel', variant: 'secondary' },
} as const satisfies Record<RunAction, Look>;

const iconOf = (look: Look): ReactNode =>
  look.icon === undefined ? undefined : <Icon icon={look.icon} size={14} />;

const RetryMenu = ({
  choices,
  onRetry,
}: {
  choices: readonly RetryChoice[];
  onRetry: (stage: number) => void;
}) => (
  <Menu.Root>
    <Menu.Trigger render={<Button variant="primary" startIcon={iconOf(LOOK.retry)} />}>
      {choices[0]?.title ?? LOOK.retry.label}
    </Menu.Trigger>
    <Menu.Popup align="end">
      {choices.map((choice) => (
        <Menu.Item
          key={choice.stage}
          lead={choice.stage}
          title={choice.title}
          description={choice.description}
          recommended={choice.recommended}
          onClick={() => {
            onRetry(choice.stage);
          }}
        />
      ))}
    </Menu.Popup>
  </Menu.Root>
);

const handlerOf = (action: Exclude<RunAction, 'retry'>, on: RunHandlers): (() => void) => {
  switch (action) {
    case 'stop':
      return on.onStop;
    case 'share':
      return on.onShare;
    case 'rerun':
      return on.onRerun;
    case 'resume':
      return on.onResume;
    case 'cancel':
      return on.onCancel;
    default:
      action satisfies never;
      throw new Error('unreachable');
  }
};

export type RunHeaderProps = {
  run: Pick<RunPage, 'title' | 'status' | 'actions' | 'retry'>;
  on: RunHandlers;
  /** Shown when the step panel is closed. */
  onOpenPanel?: (() => void) | undefined;
};

export const RunHeader = ({ run, on, onOpenPanel }: RunHeaderProps) => (
  <PageHeader
    end={
      <>
        {onOpenPanel === undefined ? null : (
          <Button
            variant="quiet"
            iconOnly={{ label: 'Open details' }}
            startIcon={<Icon icon={SidebarRightIcon} className="text-muted" />}
            onClick={onOpenPanel}
          />
        )}
        {run.actions.map((action) =>
          action === 'retry' ? (
            <RetryMenu key={action} choices={run.retry ?? []} onRetry={on.onRetry} />
          ) : (
            <Button
              key={action}
              variant={LOOK[action].variant}
              startIcon={iconOf(LOOK[action])}
              onClick={handlerOf(action, on)}
            >
              {LOOK[action].label}
            </Button>
          ),
        )}
        <Button
          variant="quiet"
          iconOnly={{ label: 'Every run of this ticket' }}
          startIcon={<Icon icon={HistoryIcon} className="text-muted" />}
          onClick={on.onHistory}
        />
      </>
    }
  >
    <Crumb
      parent="Runs"
      parentHref={HREF.runs}
      current={run.title}
      after={<StatusChip state={run.status.state} label={run.status.label} />}
    />
  </PageHeader>
);
