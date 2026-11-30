import { Autocomplete } from '@base-ui/react/autocomplete';
import { Dialog } from '@base-ui/react/dialog';
import { type ReactNode, useEffect } from 'react';
import { Kbd } from '#ui/button/index';
import { Icon, type IconSvgElement, Search01Icon } from '#ui/icon/index';

export type CommandItem = {
  readonly id: string;
  /** What the search matches against, with `keywords`. */
  readonly label: string;
  /** More words the search matches but nobody sees, e.g. a run's id and ticket. */
  readonly keywords?: string | undefined;
  readonly detail?: string | undefined;
  readonly icon?: IconSvgElement | undefined;
  /** Right-aligned extras: an id, a status chip or shortcut keys. */
  readonly end?: ReactNode | undefined;
};

export type CommandGroup = {
  readonly label: string;
  readonly items: readonly CommandItem[];
};

export type CommandMenuProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: readonly CommandGroup[];
  onSelect: (item: CommandItem) => void;
  /** Hears each change of the typed text, to look up items the menu does not hold yet. */
  onQueryChange?: ((query: string) => void) | undefined;
  placeholder?: string | undefined;
  /** A line above the results, such as that a lookup did not answer, so its missing items never read as none. */
  note?: string | undefined;
};

/**
 * The text the search matches an item against.
 * @param item The item.
 * @returns Its label, then its keywords.
 */
const searchTextOf = (item: CommandItem) =>
  item.keywords === undefined ? item.label : `${item.label} ${item.keywords}`;

/** Toggles on ⌘K (Ctrl+K off Mac) from anywhere on the page. */
const useToggleShortcut = (open: boolean, onOpenChange: (open: boolean) => void) => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      onOpenChange(!open);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange]);
};

export const CommandMenu = ({
  open,
  onOpenChange,
  groups,
  onSelect,
  onQueryChange,
  placeholder = 'Search runs, tickets and commands',
  note,
}: CommandMenuProps) => {
  useToggleShortcut(open, onOpenChange);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim transition-opacity duration-240 ease-arrive data-[ending-style]:opacity-0 data-[ending-style]:duration-180 data-[starting-style]:opacity-0 motion-reduce:transition-none" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-24">
          <Dialog.Popup
            aria-label="Command menu"
            className="flex max-h-[min(36rem,calc(100dvh-8rem))] w-full max-w-140 flex-col overflow-hidden rounded-card bg-panel text-ink shadow-pop transition-[opacity,scale] duration-240 ease-arrive outline-none data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[ending-style]:duration-180 data-[starting-style]:scale-98 data-[starting-style]:opacity-0 motion-reduce:transition-none"
          >
            <Autocomplete.Root
              open
              inline
              items={groups}
              itemToStringValue={searchTextOf}
              onValueChange={(query) => {
                onQueryChange?.(query);
              }}
              autoHighlight="always"
              keepHighlight
            >
              <div className="flex h-12 shrink-0 items-center gap-2.5 border-b-[0.5px] border-line ps-3.5 pe-3">
                <Icon icon={Search01Icon} className="text-faint" />
                <Autocomplete.Input
                  aria-label="Search"
                  placeholder={placeholder}
                  className="h-full min-w-0 flex-1 border-0 bg-transparent font-sans text-toast text-ink outline-none placeholder:text-muted"
                />
                <Dialog.Close className="cursor-pointer border-0 bg-transparent p-0 outline-none focus-visible:ring-2 focus-visible:ring-focus rounded-chip">
                  <Kbd>Esc</Kbd>
                  <span className="sr-only">Close command menu</span>
                </Dialog.Close>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-1">
                {note === undefined ? null : (
                  <output className="block px-2 pt-2.5 pb-1 text-meta text-muted">{note}</output>
                )}
                <Autocomplete.Empty className="px-2 py-6 text-body text-muted empty:hidden">
                  No matches
                </Autocomplete.Empty>
                <Autocomplete.List>
                  {(group: CommandGroup) => (
                    <Autocomplete.Group key={group.label} items={group.items}>
                      <Autocomplete.GroupLabel className="m-0 px-2 pt-2.5 pb-1 text-label font-medium tracking-[0.5px] text-muted uppercase">
                        {group.label}
                      </Autocomplete.GroupLabel>
                      <Autocomplete.Collection>
                        {(item: CommandItem) => (
                          <Autocomplete.Item
                            key={item.id}
                            value={item}
                            onClick={() => {
                              onSelect(item);
                              onOpenChange(false);
                            }}
                            className="flex h-9 cursor-pointer items-center gap-2.5 rounded-[6px] px-2 text-body text-ink select-none data-[highlighted]:bg-selected"
                          >
                            {item.icon === undefined ? null : (
                              <Icon icon={item.icon} className="text-muted" />
                            )}
                            <span className="whitespace-nowrap">{item.label}</span>
                            {item.detail === undefined ? null : (
                              <span className="min-w-0 truncate text-meta text-muted">
                                {item.detail}
                              </span>
                            )}
                            {item.end === undefined ? null : (
                              <span className="ms-auto inline-flex shrink-0 items-center gap-2">
                                {item.end}
                              </span>
                            )}
                          </Autocomplete.Item>
                        )}
                      </Autocomplete.Collection>
                    </Autocomplete.Group>
                  )}
                </Autocomplete.List>
              </div>
              <div className="flex h-10 shrink-0 items-center gap-3.5 border-t-[0.5px] border-line ps-3.5 pe-3 text-meta text-muted">
                <span className="inline-flex items-center gap-[5px]">
                  <Kbd>↑</Kbd>
                  <Kbd>↓</Kbd> move
                </span>
                <span className="inline-flex items-center gap-[5px]">
                  <Kbd>↵</Kbd> open
                </span>
              </div>
            </Autocomplete.Root>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
