import { Button } from '#ui/button/index';
import { Add01Icon, Icon, RefreshIcon, SquareLock01Icon } from '#ui/icon/index';
import { PageHeader } from '#ui/screens/frame/index';
import { CodeText } from './code-text';

export type IntegrationsHeaderProps = {
  /** How many extensions; left out while loading or before the first. */
  count?: number | undefined;
  /** Text in backticks is code. */
  meta: string;
  /** Check all and Add extension; a Viewer and the first-run page have neither. */
  actions: boolean;
  checking?: boolean | undefined;
  /** Buttons stay but do nothing while the connection is lost. */
  disabled?: boolean | undefined;
  onCheckAll: () => void;
  onAdd: () => void;
};

export const IntegrationsHeader = ({
  count,
  meta,
  actions,
  checking = false,
  disabled = false,
  onCheckAll,
  onAdd,
}: IntegrationsHeaderProps) => (
  <PageHeader
    end={
      <>
        {meta === '' ? null : (
          <span className="me-1.5 text-meta whitespace-nowrap text-muted max-md:hidden">
            <CodeText text={meta} />
          </span>
        )}
        {actions ? (
          <>
            <Button
              busy={checking}
              disabled={disabled}
              className="min-w-24"
              startIcon={<Icon icon={RefreshIcon} size={14} />}
              onClick={onCheckAll}
            >
              Check all
            </Button>
            <Button
              variant="primary"
              disabled={disabled}
              startIcon={<Icon icon={Add01Icon} size={14} />}
              onClick={onAdd}
            >
              Add extension
            </Button>
          </>
        ) : null}
      </>
    }
  >
    <h1 className="m-0 flex items-center gap-1.5 text-body font-medium text-ink">
      Integrations
      {count === undefined ? null : (
        <span className="text-meta font-normal text-muted">{count}</span>
      )}
    </h1>
  </PageHeader>
);

/** What a Viewer reads under the header in place of the controls. */
export const ViewerLine = () => (
  <p className="m-0 flex items-center gap-2 px-5 pb-1.5 text-body text-ink">
    <Icon icon={SquareLock01Icon} size={14} className="text-muted" />
    Only Admins can connect, reconnect or pause. Status and checks are the same for everyone.
  </p>
);
