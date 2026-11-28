import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Button } from '#ui/button/index';
import { CommandLineIcon, Icon, type IconSvgElement, UserIcon } from '#ui/icon/index';
import { Dialog } from '#ui/surfaces/index';
import type { FileDiff } from './diff-lines';
import { FileDiffView } from './file-diff';

/** One side of a conflict: the lines as that side has them and who wrote them when. */
export type ConflictSide = { readonly diff: FileDiff; readonly note: string };

export type ConflictDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  file: string;
  /** Who changed the file and what to do, in one or two sentences. */
  description: string;
  theirs: ConflictSide;
  yours: ConflictSide;
  onOverwrite: () => void;
  onReload: () => void;
};

const Side = ({
  icon,
  label,
  side,
}: {
  icon: IconSvgElement;
  label: string;
  side: ConflictSide;
}) => (
  <div className="min-w-0">
    <p className="m-0 mb-1.5 flex items-center gap-1.5 text-meta font-medium text-ink">
      <Icon icon={icon} size={14} />
      {label}
    </p>
    <FileDiffView diff={side.diff} />
    <p className="m-0 mt-1.5 text-meta text-muted">{side.note}</p>
  </div>
);

/** The file changed on disk while you edited it: theirs beside yours, pick one. */
export const ConflictDialog = ({
  open,
  onOpenChange,
  file,
  description,
  theirs,
  yours,
  onOverwrite,
  onReload,
}: ConflictDialogProps) => (
  <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Popup className="w-150">
      <Dialog.Title>{`${file} changed while you were editing`}</Dialog.Title>
      <Dialog.Body>
        <Dialog.Description>{description}</Dialog.Description>
        <div className="grid grid-cols-2 gap-3">
          <Side icon={CommandLineIcon} label="On disk now" side={theirs} />
          <Side icon={UserIcon} label="Yours, not saved" side={yours} />
        </div>
      </Dialog.Body>
      <Dialog.Footer className="justify-end">
        <Dialog.Close render={<Button />}>Keep editing</Dialog.Close>
        <Button onClick={onOverwrite}>Overwrite with mine</Button>
        <Button variant="primary" onClick={onReload}>
          Reload theirs
        </Button>
      </Dialog.Footer>
    </Dialog.Popup>
  </AlertDialog.Root>
);
