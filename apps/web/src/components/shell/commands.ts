import type { CommandGroup, CommandItem, NavItem } from '@edgar/ui/navigation';
import { PlayListIcon } from '@edgar/ui/icon';
import { navGroups } from '@edgar/ui/screens';
import { noteOf, runNameOf } from '#web/library/rules/runs';
import type { RunHit } from '#web/library/services/shell';

/**
 * Builds the command menu's lists: the runs the search found, each named by its card or source and its revision, then every page; each item's id is the address it opens.
 * @param runs The runs found for the typed text.
 * @param costs Whether the person may see costs, which lists Errors, Usage, Agents and Integrations.
 * @param screens The extension screens the person may open.
 * @returns The groups, with no Runs group when none was found.
 */
export function commandGroupsOf(
  runs: readonly RunHit[],
  costs: boolean,
  screens: readonly NavItem[] = [],
): readonly CommandGroup[] {
  const pages: readonly CommandItem[] = navGroups({ waiting: 0, costs, screens }).flatMap((group) =>
    group.items.flatMap((item) =>
      'icon' in item ? [{ id: item.href, label: item.label, icon: item.icon }] : [],
    ),
  );
  const found: readonly CommandItem[] = runs.map((run) => ({
    id: `/runs/${encodeURIComponent(run.runId)}`,
    label: run.title,
    detail: [runNameOf(run), noteOf(run)].filter((part) => part !== undefined).join(' · '),
    keywords: `${run.ticketKey === undefined ? '' : `${run.ticketKey} `}${run.ticket} ${run.runId}`,
    icon: PlayListIcon,
  }));
  const goTo = { label: 'Go to', items: pages };
  return found.length === 0 ? [goTo] : [{ label: 'Runs', items: found }, goTo];
}
