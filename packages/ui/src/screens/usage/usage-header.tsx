import { Button } from '#ui/button/index';
import { Download04Icon, Icon } from '#ui/icon/index';
import { PageHeader } from '#ui/screens/frame/index';

export type UsageHeaderProps = {
  /** Export CSV shows only once there is spend to export. */
  canExport: boolean;
  onExport: () => void;
};

export const UsageHeader = ({ canExport, onExport }: UsageHeaderProps) => (
  <PageHeader
    end={
      canExport ? (
        <Button startIcon={<Icon icon={Download04Icon} size={14} />} onClick={onExport}>
          Export CSV
        </Button>
      ) : undefined
    }
  >
    <h1 className="m-0 text-body font-medium text-ink">Usage</h1>
  </PageHeader>
);

export type UsageRangeProps = {
  /** The window the figures cover, e.g. "This month". */
  range: string;
  /** "$1,846.30 · 214 runs". */
  meta: string;
};

/** The window the page covers across every project, and its tally. */
export const UsageRange = ({ range, meta }: UsageRangeProps) => (
  <div className="flex h-10 shrink-0 items-center gap-1 ps-6 pe-3">
    <span className="text-body whitespace-nowrap text-text">{range}</span>
    {meta === '' ? null : (
      <span className="ms-auto text-meta whitespace-nowrap text-muted">{meta}</span>
    )}
  </div>
);
