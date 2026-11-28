import { Button } from '#ui/button/index';
import { StatusChip } from '#ui/data-display/index';
import {
  Archive01Icon,
  Clock01Icon,
  Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
} from '#ui/icon/index';
import type { Access, AgentPage, InstructionsEdit } from '#ui/screens/agents/types';
import { KeyCap } from '#ui/screens/frame/index';

/** The badge after the agent's name in the crumb. */
export const AgentChip = ({ agent }: { agent: AgentPage }) => {
  switch (agent.kind) {
    case 'standing':
      return (
        <span className="inline-flex h-5 items-center rounded-chip bg-wash px-1.5 text-meta font-medium text-text">
          Standing
        </span>
      );
    case 'temporary':
      return <StatusChip state="pending" label="Temporary" icon={Clock01Icon} />;
    case 'failing':
      return <StatusChip state="failed" label="Failing lately" />;
    default:
      agent satisfies never;
      throw new Error('unreachable');
  }
};

const More = ({ onMore }: { onMore: () => void }) => (
  <Button
    variant="quiet"
    iconOnly={{ label: 'More actions' }}
    startIcon={<Icon icon={MoreHorizontalIcon} className="text-muted" />}
    onClick={onMore}
  />
);

export type AgentActionsProps = {
  agent: AgentPage;
  access: Access;
  edit?: InstructionsEdit | undefined;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onKeep: () => void;
  onMore: () => void;
  openRetire: () => void;
};

/** Save and Cancel while editing; otherwise what this access may do to this kind of agent. */
export const AgentActions = (props: AgentActionsProps) => {
  const { agent, access, edit } = props;
  if (edit !== undefined) {
    return (
      <>
        <Button disabled={edit.state === 'saving'} onClick={props.onCancelEdit}>
          Cancel <KeyCap>Esc</KeyCap>
        </Button>
        <Button variant="primary" busy={edit.state === 'saving'} onClick={props.onSaveEdit}>
          Save <KeyCap onPrimary>⌘↵</KeyCap>
        </Button>
      </>
    );
  }
  if (access === 'viewer') return null;
  if (agent.kind === 'temporary') {
    return (
      <>
        <Button onClick={props.onKeep}>Keep as standing agent</Button>
        <Button startIcon={<Icon icon={Archive01Icon} size={14} />} onClick={props.openRetire}>
          Retire
        </Button>
        <More onMore={props.onMore} />
      </>
    );
  }
  return (
    <>
      {access === 'admin' ? (
        <Button startIcon={<Icon icon={PencilEdit02Icon} size={14} />} onClick={props.onEdit}>
          Edit instructions
        </Button>
      ) : null}
      <More onMore={props.onMore} />
    </>
  );
};
