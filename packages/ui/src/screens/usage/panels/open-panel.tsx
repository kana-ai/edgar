import type { Remote } from '#ui/screens/frame/index';
import type { CostLine, UsageData, UsagePanel } from '#ui/screens/usage/types';
import { DayPanel, HeldPanel, OverrunPanel } from './usage-panels';

export type OpenPanelProps = {
  data: UsageData;
  panel?: UsagePanel | undefined;
  /** The runs of the day open in the panel. */
  dayRuns: Remote<readonly CostLine[], 'unavailable'> | undefined;
  /** An Admin gets the run limit choices. */
  canManage: boolean;
  onPanel: (panel: UsagePanel | undefined) => void;
  onStopRun?: ((ticket: string) => void) | undefined;
  onAddToRun?: ((ticket: string) => void) | undefined;
};

/** The side panel the page has open: the held runs, a run at its limit, or one day. */
export const OpenPanel = ({
  data,
  panel,
  dayRuns,
  canManage,
  onPanel,
  onStopRun,
  onAddToRun,
}: OpenPanelProps) => {
  const close = () => {
    onPanel(undefined);
  };
  if (panel === undefined) return null;
  switch (panel.kind) {
    case 'held':
      return <HeldPanel lines={data.held ?? []} onClose={close} />;
    case 'run':
      return data.overrun?.ticket === panel.ticket ? (
        <OverrunPanel
          overrun={data.overrun}
          canManage={canManage}
          onClose={close}
          onStop={onStopRun}
          onAdd={onAddToRun}
        />
      ) : null;
    case 'day': {
      const at = data.days.findIndex((d) => d.key === panel.key);
      const day = data.days[at];
      if (day === undefined) return null;
      return (
        <DayPanel
          day={day}
          lines={dayRuns ?? { state: 'loading' }}
          previous={data.days[at - 1]?.key}
          next={data.days[at + 1]?.key}
          onDay={(key) => {
            onPanel({ kind: 'day', key });
          }}
          onClose={close}
        />
      );
    }
    default:
      panel satisfies never;
      throw new Error('unreachable');
  }
};
