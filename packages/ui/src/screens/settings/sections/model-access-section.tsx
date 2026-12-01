import { Button } from '#ui/button/index';
import { StatusChip } from '#ui/data-display/index';
import { Notice, StatePage } from '#ui/feedback/index';
import { Icon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import { BRAND, KeyState, TestButton } from '#ui/screens/settings/sections/keys-section';
import {
  type Editing,
  Mono,
  PageTitle,
  Row,
  Section,
} from '#ui/screens/settings/sections/settings-rows';
import { PROVIDER_NAMES } from '#ui/screens/settings/settings-logic';
import type { WorkspaceKey } from '#ui/screens/settings/types';

const KINDS = { subscription: 'Subscription', api_key: 'API key' } as const satisfies Record<
  WorkspaceKey['kind'],
  string
>;

/**
 * The chip of a workspace key: not set, not tested yet, or what its last test found.
 * @param props The key.
 * @returns The chip.
 */
const WorkspaceKeyState = ({ workspaceKey }: { workspaceKey: WorkspaceKey }) => {
  const { state } = workspaceKey;
  switch (state) {
    case 'unset':
      return <StatusChip state="parked" label="Not set" />;
    case 'untested':
      return <StatusChip state="pending" label="Not tested" />;
    case 'active':
    case 'limited':
    case 'broken':
      return <KeyState modelKey={{ ...workspaceKey, state }} />;
    default:
      state satisfies never;
      throw new Error('unreachable');
  }
};

/**
 * One workspace key: its provider, name, kind and variable, its state, and Test once .env sets it.
 * @param props The key and what Test calls.
 * @returns The row, with a line under it when the provider refused the key.
 */
const WorkspaceKeyRow = ({
  workspaceKey,
  onTest,
}: {
  workspaceKey: WorkspaceKey;
  onTest: (variable: string) => Promise<void>;
}) => (
  <>
    <Row
      lead={
        <span className="inline-flex h-7 w-5 shrink-0 items-center justify-center text-ink">
          <Icon icon={BRAND[workspaceKey.provider]} size={16} />
        </span>
      }
      label={workspaceKey.label}
      help={
        <>
          {`${KINDS[workspaceKey.kind]} · `}
          <Mono>{workspaceKey.variable}</Mono>
        </>
      }
    >
      <WorkspaceKeyState workspaceKey={workspaceKey} />
      {workspaceKey.state === 'unset' ? null : (
        <TestButton name={workspaceKey.label} onTest={() => onTest(workspaceKey.variable)} />
      )}
    </Row>
    {workspaceKey.state === 'broken' ? (
      <Notice tone="bad" className="-mt-1.5 pb-3 text-[12.5px] leading-[18px]">
        {`${PROVIDER_NAMES[workspaceKey.provider]} refused this key. Change it in .env, then restart EDGAR.`}
      </Notice>
    ) : null}
  </>
);

export type ModelAccessSectionProps = {
  /** The workspace's keys; left out when they did not load. */
  keys: readonly WorkspaceKey[] | undefined;
  editing: Editing;
  onTest: (variable: string) => Promise<void>;
  onRetry: () => void;
};

/**
 * The workspace's model keys, for Admins: each key .env sets, and what its last test found, never its value.
 * @param props The keys, the editing state, what Test calls and what Retry calls.
 * @returns The Model access page.
 */
export const ModelAccessSection = ({ keys, editing, onTest, onRetry }: ModelAccessSectionProps) => (
  <>
    <PageTitle title="Model access" editing={editing}>
      The keys every run can fall back on. Members’ own keys stay private to them.
    </PageTitle>
    <Section
      title="Workspace keys"
      description="Read from .env when EDGAR starts. Change them there."
    >
      {keys === undefined ? (
        <StatePage
          size="section"
          className="pt-6"
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="Workspace keys didn’t load"
          action={<Button onClick={onRetry}>Retry</Button>}
        >
          The server didn’t answer. Nothing was changed.
        </StatePage>
      ) : (
        keys.map((workspaceKey) => (
          <WorkspaceKeyRow
            key={workspaceKey.variable}
            workspaceKey={workspaceKey}
            onTest={onTest}
          />
        ))
      )}
    </Section>
  </>
);
