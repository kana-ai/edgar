import type { OutputOf } from '@edgar/contracts';
import type { NavItem } from '@edgar/ui/navigation';
import * as icons from '@hugeicons/core-free-icons';
import { DashboardSquare01Icon } from '@hugeicons/core-free-icons';

/** Every Hugeicons free icon by its export name; read on the server only, since it holds the whole set. */
const named = new Map(Object.entries(icons));

/**
 * Turns the extension screens a person may open into sidebar items: each opens `/x/<mountId>/<id>`, with the Hugeicons icon its extension names, or a plain square when this build has no icon of that name.
 * @param screens The screens the account route lists.
 * @returns The items, in the order given.
 */
export function screenItemsOf(screens: OutputOf<'account'>['screens']): readonly NavItem[] {
  return screens.map((screen) => ({
    id: `x:${screen.mountId}:${screen.id}`,
    label: screen.label,
    href: `/x/${encodeURIComponent(screen.mountId)}/${screen.id}`,
    icon: named.get(screen.icon) ?? DashboardSquare01Icon,
  }));
}
