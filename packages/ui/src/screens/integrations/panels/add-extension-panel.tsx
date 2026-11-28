import { useEffect } from 'react';
import { Button } from '#ui/button/index';
import { Select } from '#ui/field/index';
import { Add01Icon, Icon } from '#ui/icon/index';
import { KeyCap } from '#ui/screens/frame/index';
import { DetailPanel } from '#ui/surfaces/index';
import type { AddChoice, AddExtension } from '#ui/screens/integrations/types';
import { ChangeStep, CheckStep, RestartStep, VariablesStep } from './add-steps';
import { Note } from './doctor-checks';

export type AddExtensionPanelProps = {
  addition: AddExtension;
  onCancel: () => void;
  onPick: (id: string) => void;
  /** Runs the doctor again, as Check all does. */
  onCheck: () => void;
  onCopy: (text: string) => void;
};

const AddTile = () => (
  <span
    aria-hidden="true"
    className="inline-flex size-7 items-center justify-center rounded-[8px] text-muted inset-ring-[0.5px] inset-ring-rule"
  >
    <Icon icon={Add01Icon} size={14} />
  </span>
);

/** The choices with the picked one kept, since it leaves the choices once it is mounted. */
const optionsOf = (addition: AddExtension): readonly AddChoice[] => {
  const { choices, picked } = addition;
  return picked === undefined || choices.some((choice) => choice.id === picked.id)
    ? choices
    : [picked, ...choices];
};

/** Adding an extension: pick one, then the change to edgar.config.ts, its variables, the restart and a check; EDGAR never writes the file. */
export const AddExtensionPanel = ({
  addition,
  onCancel,
  onPick,
  onCheck,
  onCopy,
}: AddExtensionPanelProps) => {
  const { picked } = addition;
  const options = optionsOf(addition);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onCancel]);
  return (
    <DetailPanel
      open
      onClose={onCancel}
      label="Add an extension"
      className="w-100"
      tile={<AddTile />}
      title="Add an extension"
      sub="You change edgar.config.ts on the server"
    >
      <div className="flex flex-col gap-5">
        {options.length === 0 ? (
          <Note text="Every extension this EDGAR ships is mounted. Another one is added by its package, as Extensions in the docs says." />
        ) : (
          <Select
            label="Extension"
            placeholder="Pick an extension"
            className="w-full"
            value={picked?.id ?? ''}
            options={options.map((choice) => ({
              value: choice.id,
              label: choice.id,
              description: choice.package,
            }))}
            onValueChange={onPick}
          />
        )}
        {picked === undefined ? null : (
          <>
            <ChangeStep choice={picked} onCopy={onCopy} />
            <VariablesStep choice={picked} />
            <RestartStep onCopy={onCopy} />
            <CheckStep choice={picked} check={addition.check} onCheck={onCheck} />
          </>
        )}
        <div className="flex justify-end">
          <Button size="lg" onClick={onCancel}>
            Close <KeyCap>Esc</KeyCap>
          </Button>
        </div>
      </div>
    </DetailPanel>
  );
};
