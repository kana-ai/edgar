import { useState } from 'react';
import { AgentBody } from './agent/agent-body';
import { AgentActions, AgentChip } from './agent/agent-header';
import { InstructionsEditor } from './agent/instructions-editor';
import { ReviewPanel } from './agent/review-panel';
import { StateLine, useSaveKeys } from '#ui/screens/config-edit/index';
import { Crumb, HREF, PageHeader, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import { RetireDialog } from './retire-dialog';
import type { Access, AgentPage, InstructionsActions, InstructionsEdit } from './types';

export type AgentScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  accountName: string;
  access: Access;
  agent: AgentPage;
  /** Instructions open in the editor; standing agents only. */
  edit?: InstructionsEdit | undefined;
  /** Edits the instructions; without it there is no Edit instructions and no editor. */
  instructions?: InstructionsActions | undefined;
  /** Keeps a temporary agent; without it there is no Keep as standing agent. */
  onKeep?: (() => void) | undefined;
  onRetire: (id: string) => ConfirmationOutcome | Promise<ConfirmationOutcome>;
  /** The retire dialog already open. */
  initialRetireOpen?: boolean | undefined;
  onMore: () => void;
  onOpenRuns: () => void;
  onOpenIntegrations: () => void;
  /** Retries a failing agent's runs; without it there is no retry button. */
  onRetryRuns?: (() => void) | undefined;
};

/** One agent: what it is told, what it can use, how its recent work went; Admins edit it here. */
export const AgentScreen = (props: AgentScreenProps) => {
  const { agent, edit, instructions } = props;
  const [retireOpen, setRetireOpen] = useState(props.initialRetireOpen === true);
  const editing =
    edit !== undefined && instructions !== undefined && agent.kind === 'standing'
      ? { agent, edit, on: instructions }
      : undefined;
  useSaveKeys({
    enabled: editing !== undefined && editing.edit.state !== 'saving',
    save: 'Enter',
    onSave: () => {
      editing?.on.onSaveEdit();
    },
    onCancel: () => {
      editing?.on.onCancelEdit();
    },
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
            edit={editing?.edit}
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
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto ps-6 pe-6 pt-3 pb-10 max-md:ps-4 max-md:pe-4">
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
          onDraftChange={editing.on.onDraftChange}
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
