import { Button } from '#ui/button/index';
import { Switch } from '#ui/field/index';
import { Icon, MoreHorizontalIcon } from '#ui/icon/index';
import { Menu } from '#ui/surfaces/index';
import type { Extension } from '#ui/screens/integrations/types';

/** A row's one control: the feeder switch when it has a handler, the fix, the menu, or nothing for a Viewer. */
export const RowEnd = ({
  extension,
  canManage,
  stale,
  onAction,
  onFeeder,
}: {
  extension: Extension;
  canManage: boolean;
  stale: boolean;
  onAction: (id: string, action: string) => void;
  onFeeder?: ((id: string, on: boolean) => void) | undefined;
}) => {
  const { end } = extension;
  switch (end.kind) {
    case 'switch':
      return onFeeder === undefined ? null : (
        <Switch
          aria-label={`Take new items from ${extension.name}`}
          checked={end.on}
          disabled={!canManage || stale}
          onCheckedChange={(on: boolean) => {
            onFeeder(extension.id, on);
          }}
        />
      );
    case 'fix':
      return canManage ? (
        <Button
          variant={end.primary ? 'primary' : 'secondary'}
          onClick={() => {
            onAction(extension.id, end.id);
          }}
        >
          {end.label}
        </Button>
      ) : null;
    case 'menu':
      return canManage ? (
        <Menu.Root>
          <Menu.Trigger
            disabled={stale}
            render={
              <Button
                variant="quiet"
                iconOnly={{ label: `More for ${extension.name}` }}
                startIcon={<Icon icon={MoreHorizontalIcon} size={16} className="text-muted" />}
              />
            }
          />
          <Menu.Popup align="end" className="w-56">
            <Menu.Item
              title="Check again"
              description={`Runs edgar doctor ${extension.id}`}
              onClick={() => {
                onAction(extension.id, 'check');
              }}
            />
            <Menu.Item
              title="Show the checks"
              onClick={() => {
                onAction(extension.id, 'open');
              }}
            />
          </Menu.Popup>
        </Menu.Root>
      ) : null;
    case 'none':
      return null;
    default:
      end satisfies never;
      throw new Error('unreachable');
  }
};
