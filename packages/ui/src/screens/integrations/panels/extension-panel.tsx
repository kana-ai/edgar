import { Button } from '#ui/button/index';
import { PropertyList } from '#ui/data-display/index';
import { DetailPanel } from '#ui/surfaces/index';
import { HealthChip, LogoTile } from '#ui/screens/integrations/marks';
import { DoctorChecks, Note } from './doctor-checks';
import type { Extension, ExtensionDetail } from '#ui/screens/integrations/types';

export type ExtensionPanelProps = {
  extension: Extension;
  detail: ExtensionDetail;
  canManage: boolean;
  onClose: () => void;
  onAction: (id: string, action: string) => void;
};

/** The panel behind a row: facts, the doctor checks, what it means, and the one fix. */
export const ExtensionPanel = ({
  extension,
  detail,
  canManage,
  onClose,
  onAction,
}: ExtensionPanelProps) => (
  <DetailPanel
    open
    onClose={onClose}
    label={`${extension.name} details`}
    className="w-96"
    tile={<LogoTile logo={extension.logo} small />}
    title={extension.name}
    sub={extension.sub.split(' · ')[0]}
    status={<HealthChip health={detail.health} />}
  >
    <PropertyList
      items={detail.properties.map((p) => ({
        label: p.label,
        value: p.mono === true ? <span className="font-mono text-meta">{p.value}</span> : p.value,
      }))}
    />
    <DoctorChecks command={detail.command} checks={detail.checks} />
    {detail.lately === undefined ? null : (
      <section aria-label="Lately">
        <h3 className="m-0 mb-1 text-meta font-normal text-muted">Lately</h3>
        <ul className="m-0 list-none p-0">
          {detail.lately.map((item) => (
            <li key={item.text} className="flex h-6 items-center gap-2 text-body text-ink">
              <span aria-hidden="true" className="size-0.75 rounded-full bg-faint" />
              <span className="flex-1 truncate">{item.text}</span>
              <span className="text-meta text-muted">{item.time}</span>
            </li>
          ))}
        </ul>
      </section>
    )}
    <div className="flex flex-col gap-5">
      {detail.notes?.map((note) => (
        <Note key={note} text={note} />
      ))}
      {detail.aside === undefined ? null : <Note text={detail.aside} muted />}
      {canManage && detail.actions !== undefined ? (
        <div className="flex gap-2">
          {detail.actions.map((action) => (
            <Button
              key={action.id}
              variant={action.primary ? 'primary' : 'secondary'}
              onClick={() => {
                onAction(extension.id, action.id);
              }}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
      {!canManage && detail.viewerNote !== undefined ? (
        <Note text={detail.viewerNote} muted />
      ) : null}
    </div>
  </DetailPanel>
);
