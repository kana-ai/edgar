import { Button } from '#ui/button/index';
import type { Extension } from '#ui/screens/integrations/types';

/** A row's one control: the fix the doctor names, or nothing. */
export const RowEnd = ({
  extension,
  stale,
  onAction,
}: {
  extension: Extension;
  stale: boolean;
  onAction: (id: string, action: string) => void;
}) => {
  const { end } = extension;
  switch (end.kind) {
    case 'fix':
      return (
        <Button
          variant={end.primary ? 'primary' : 'secondary'}
          disabled={stale}
          onClick={() => {
            onAction(extension.id, end.id);
          }}
        >
          {end.label}
        </Button>
      );
    case 'none':
      return null;
    default:
      end satisfies never;
      throw new Error('unreachable');
  }
};
