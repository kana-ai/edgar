import { type ReactNode, useState } from 'react';
import { LoadMore, RunList, type RunListItem } from '#ui/data-display/index';
import { ArrowDown01Icon, ArrowRight01Icon, Icon } from '#ui/icon/index';

export type RunGroup = {
  readonly id: string;
  readonly label: string;
  readonly items: readonly RunListItem[];
  /** How many runs the group holds at the source; the heading shows it, not the rows loaded. */
  readonly count?: number | undefined;
  /** The note at the right of the heading, e.g. "next: PLAT-420 · 4 of 4 workers busy". */
  readonly end?: string | undefined;
  readonly startsOpen: boolean;
  /** Shown under an open heading when the group is empty. */
  readonly empty?: ReactNode | undefined;
  /** Set when the group holds more runs than it shows: the count gets a plus, and a link under the rows opens all of them. */
  readonly onSeeAll?: (() => void) | undefined;
};

export type RunGroupsProps = {
  groups: readonly RunGroup[];
  selectedKey?: string | undefined;
  onSelect: (key: string) => void;
};

/** Home's sections, each a heading that folds its rows. */
export const RunGroups = ({ groups, selectedKey, onSelect }: RunGroupsProps) => {
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(groups.filter((group) => group.startsOpen).map((group) => group.id)),
  );
  const toggle = (id: string) => {
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  return (
    <>
      {groups.map((group) => {
        const isOpen = open.has(group.id);
        return (
          <section key={group.id} aria-label={group.label}>
            <h2 className="m-0 mt-2">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => {
                  toggle(group.id);
                }}
                className="flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent px-2 text-start text-body font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <Icon
                  icon={isOpen ? ArrowDown01Icon : ArrowRight01Icon}
                  size={14}
                  className="text-faint"
                />
                {group.label}
                <span className="text-meta font-normal text-muted">
                  {group.count ??
                    (group.onSeeAll === undefined ? group.items.length : `${group.items.length}+`)}
                </span>
                {group.end === undefined ? null : (
                  <span className="ms-auto text-meta font-normal text-muted">{group.end}</span>
                )}
              </button>
            </h2>
            {isOpen && group.items.length > 0 ? (
              <RunList
                label={group.label}
                items={group.items}
                selectedKey={selectedKey}
                onSelect={onSelect}
              />
            ) : null}
            {isOpen && group.items.length === 0 ? group.empty : null}
            {isOpen && group.onSeeAll !== undefined ? (
              <LoadMore label="See all in Runs" onLoad={group.onSeeAll} />
            ) : null}
          </section>
        );
      })}
    </>
  );
};
