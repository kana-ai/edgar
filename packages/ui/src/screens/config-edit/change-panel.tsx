import type { ReactNode } from 'react';
import { Button } from '#ui/button/index';
import { KindTile, StatusChip } from '#ui/data-display/index';
import { FileCodeIcon, Icon } from '#ui/icon/index';
import { KeyCap } from '#ui/screens/frame/index';
import { DetailPanel } from '#ui/surfaces/index';
import { CommandWell } from './command-well';
import type { FileDiff } from './diff-lines';
import { FileDiffView } from './file-diff';
import { SaveSteps } from './save-steps';
import type { SaveStep, CommandLine } from './types';
import { useSaveKeys } from './use-save-keys';

/** Where a change to a settings file stands, from first edit to its end. */
export type ChangeState =
  | { readonly kind: 'editing' }
  | { readonly kind: 'saving'; readonly steps: readonly SaveStep[] }
  | {
      readonly kind: 'saved';
      readonly steps: readonly SaveStep[];
      /** "by you at 10:14". */
      readonly by: string;
      readonly summary: string;
    }
  | {
      readonly kind: 'refused';
      readonly steps: readonly SaveStep[];
      /** What the check said about the value, shown under its field. */
      readonly reason: string;
      readonly doctor: readonly CommandLine[];
      /** The button that applies the CLI's suggested fix, e.g. "Use $12". */
      readonly fixLabel: string;
    }
  | {
      readonly kind: 'rolled-back';
      readonly steps: readonly SaveStep[];
      readonly doctor: readonly CommandLine[];
      readonly summary: string;
    };

/** One unsaved setting: what it writes, where, and the same change as a CLI command. */
export type ConfigChange = {
  readonly key: string;
  /** The new value as written to the file. */
  readonly value: string;
  readonly file: string;
  /** The settings page it came from, e.g. "General". */
  readonly where: string;
  readonly diff: FileDiff;
  readonly command: string;
  /** What saving changes for people, in one line. */
  readonly effect?: string | undefined;
  /** What the value's rule says about it as typed; Save stays off while there is one. */
  readonly problem?: string | undefined;
  readonly state: ChangeState;
};

export type ChangePanelProps = {
  change: ConfigChange;
  onSave: () => void;
  onDiscard: () => void;
  /** Applies the refusal's suggested fix. */
  onFix: () => void;
  onClose: () => void;
  onCopy: (text: string) => void;
};

const stepsOf = (file: string): readonly SaveStep[] => [
  { label: '1. Check the new value', mark: 'todo' },
  { label: `2. Write ${file}`, mark: 'todo' },
  { label: '3. Run edgar doctor', mark: 'todo' },
  { label: '4. Reload settings', mark: 'todo' },
];

const HEAD = {
  editing: { title: '1 change, not saved', chip: undefined },
  saving: { title: 'Saving', chip: undefined },
  saved: { title: 'Saved', chip: { state: 'succeeded', label: 'Saved' } },
  refused: { title: 'Not saved', chip: { state: 'failed', label: 'Refused' } },
  'rolled-back': { title: 'Not saved', chip: { state: 'failed', label: 'Check failed' } },
} as const satisfies Record<
  ChangeState['kind'],
  { title: string; chip: { state: 'succeeded' | 'failed'; label: string } | undefined }
>;

const Text = ({ lead, children }: { lead?: string | undefined; children: ReactNode }) => (
  <p className="m-0 text-body text-text">
    {lead === undefined ? null : <b className="font-medium text-ink">{`${lead} `}</b>}
    {children}
  </p>
);

const Footer = ({ children }: { children: ReactNode }) => (
  <div className="flex justify-end gap-2">{children}</div>
);

const Body = ({ change, onSave, onDiscard, onFix, onClose, onCopy }: ChangePanelProps) => {
  const { state } = change;
  switch (state.kind) {
    case 'editing':
      return (
        <>
          {change.effect === undefined ? null : <Text>{change.effect}</Text>}
          <CommandWell heading="Same as" lines={[{ text: change.command }]} onCopy={onCopy} />
          <SaveSteps heading="When you save" steps={stepsOf(change.file)} />
          <Footer>
            <Button size="lg" onClick={onDiscard}>
              Discard <KeyCap>Esc</KeyCap>
            </Button>
            <Button
              size="lg"
              variant="primary"
              disabled={change.problem !== undefined}
              onClick={onSave}
            >
              Save <KeyCap onPrimary>⌘S</KeyCap>
            </Button>
          </Footer>
        </>
      );
    case 'saving':
      return (
        <>
          <SaveSteps heading="Saving" steps={state.steps} />
          <Text>If the check fails, EDGAR puts the old file back.</Text>
          <Footer>
            <Button size="lg" disabled>
              Discard <KeyCap>Esc</KeyCap>
            </Button>
            <Button size="lg" variant="primary" busy>
              Save <KeyCap onPrimary>⌘S</KeyCap>
            </Button>
          </Footer>
        </>
      );
    case 'saved':
      return (
        <>
          <SaveSteps heading="Saved" steps={state.steps} />
          <Text>{state.summary}</Text>
          <Footer>
            <Button onClick={onClose}>Close</Button>
          </Footer>
        </>
      );
    case 'refused':
      return (
        <>
          <SaveSteps heading="Saving" steps={state.steps} />
          <Text lead="Nothing was written.">{`${change.file} is as it was.`}</Text>
          <CommandWell heading="What edgar doctor says" lines={state.doctor} onCopy={onCopy} />
          <Footer>
            <Button onClick={onDiscard}>Discard</Button>
            <Button variant="primary" onClick={onFix}>
              {state.fixLabel}
            </Button>
          </Footer>
        </>
      );
    case 'rolled-back':
      return (
        <>
          <SaveSteps heading="Saving" steps={state.steps} />
          <Text lead="The old file is back.">{state.summary}</Text>
          <CommandWell heading="What edgar doctor says" lines={state.doctor} onCopy={onCopy} />
          <Footer>
            <Button onClick={onDiscard}>Discard</Button>
            <Button variant="primary" onClick={onSave}>
              Save again
            </Button>
          </Footer>
        </>
      );
    default:
      state satisfies never;
      throw new Error('unreachable');
  }
};

/** The change before it is written: its diff, the CLI twin, the save steps and how it ended. */
export const ChangePanel = (props: ChangePanelProps) => {
  const { change } = props;
  const head = HEAD[change.state.kind];
  useSaveKeys({
    enabled: change.state.kind === 'editing' && change.problem === undefined,
    save: 's',
    onSave: props.onSave,
    onCancel: props.onDiscard,
  });
  return (
    <DetailPanel
      open
      onClose={props.onClose}
      label="Unsaved change"
      closeLabel="Close the change"
      className="w-96"
      tile={
        <KindTile tone="stage" className="size-7 rounded-lg [&_svg]:size-3.5">
          <Icon icon={FileCodeIcon} size={14} />
        </KindTile>
      }
      title={head.title}
      sub={`${change.file} · ${change.state.kind === 'saved' ? change.state.by : change.where}`}
      status={
        head.chip === undefined ? undefined : (
          <StatusChip state={head.chip.state} label={head.chip.label} />
        )
      }
    >
      <FileDiffView diff={change.diff} file={change.file} />
      <Body {...props} />
    </DetailPanel>
  );
};
