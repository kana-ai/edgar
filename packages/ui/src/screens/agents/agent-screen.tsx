import { useState } from 'react';
import { AgentBody } from './agent/agent-body';
import { AgentActions, AgentChip } from './agent/agent-header';
import { InstructionsEditor } from './agent/instructions-editor';
import { ReviewPanel } from './agent/review-panel';
import { StateLine, useSaveKeys } from '#ui/screens/config-edit/index';
import { Crumb, HREF, PageHeader, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import { RetireDialog } from './retire-dialog';
import type { Access, AgentPage, InstructionsEdit } from './types';

export type AgentScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  accountName: string;
  access: Access;
  agent: AgentPage;
  /** Instructions open in the editor; standing agents only. */
  edit?: InstructionsEdit | undefined;
  onEdit: () => void;
  onDraftChange: (text: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onKeep: () => void;
  onRetire: (id: string) => ConfirmationOutcome | Promise<ConfirmationOutcome>;
  /** The retire dialog already open. */
  initialRetireOpen?: boolean | undefined;
  onMore: () => void;
  onOpenRuns: () => void;
  onOpenIntegrations: () => void;
  onRetryRuns: () => void;
};

/** One agent: what it is told, what it can use, how its recent work went; Admins edit it here. */
export const AgentScreen = (props: AgentScreenProps) => {
  const { agent, edit } = props;
  const [retireOpen, setRetireOpen] = useState(props.initialRetireOpen === true);
  const editing = edit !== undefined && agent.kind === 'standing' ? { agent, edit } : undefined;
  useSaveKeys({
    enabled: editing !== undefined && editing.edit.state !== 'saving',
    save: 'Enter',
    onSave: props.onSaveEdit,
    onCancel: props.onCancelEdit,
  });
  return (
    <ScreenFrame
      current="agents"
      waitingCount={props.waitingCount}
      accountName={props.accountName}
      nav={props.nav}
      detail={
        editing === undefined ? undefined : (
          <ReviewPanel agent={editing.agent} edit={editing.edit} />
        )
      }
    >
      <PageHeader
        end={
          <AgentActions
            {...props}
            openRetire={() => {
              setRetireOpen(true);
            }}
          />
        }
      >
        <Crumb
          parent="Agents"
          parentHref={HREF.agents}
          current={
            editing === undefined ? (
              agent.name
            ) : (
              <>
                {agent.name} <span className="font-normal text-faint">/</span> Instructions
              </>
            )
          }
          after={editing === undefined ? <AgentChip agent={agent} /> : undefined}
        />
      </PageHeader>
      {editing === undefined ? (
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto ps-6 pe-6 pt-3 pb-10">
          {props.access === 'viewer' ? (
            <StateLine tone="info">
              You can read instructions and skills. Admins change them, here or in the files, and
              the same check runs.
            </StateLine>
          ) : null}
          <AgentBody {...props} />
        </div>
      ) : (
        <InstructionsEditor
          agent={editing.agent}
          edit={editing.edit}
          onDraftChange={props.onDraftChange}
        />
      )}
      {agent.kind === 'temporary' ? (
        <RetireDialog
          open={retireOpen}
          onOpenChange={setRetireOpen}
          name={agent.name}
          stops={agent.retire.stops}
          stays={agent.retire.stays}
          onRetire={() => props.onRetire(agent.id)}
        />
      ) : null}
    </ScreenFrame>
  );
};
