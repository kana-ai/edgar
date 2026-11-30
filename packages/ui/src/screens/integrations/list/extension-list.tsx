import { useState } from 'react';
import { LoadMore, type LoadMoreProps } from '#ui/data-display/index';
import { ArrowDown01Icon, ArrowRight01Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { HealthMark, LogoTile } from '#ui/screens/integrations/marks';
import type { Extension, ExtensionKind } from '#ui/screens/integrations/types';
import { RowEnd } from './row-end';

const GROUPS = {
  tracker: 'Tracker',
  repository: 'Repositories',
  modelKey: 'Model keys',
  channel: 'Channels',
  feeder: 'Feeders',
  signIn: 'Sign-in',
} as const satisfies Record<ExtensionKind, string>;

const ORDER: readonly ExtensionKind[] = [
  'tracker',
  'repository',
  'modelKey',
  'channel',
  'feeder',
  'signIn',
];

export type ExtensionListProps = {
  extensions: readonly Extension[];
  selectedId?: string | undefined;
  /** A Viewer sees statuses only: no menus, no fixes, switches locked. */
  canManage: boolean;
  /** Statuses from before a lost connection: dimmed, every control off. */
  stale?: boolean | undefined;
  onOpen: (id: string) => void;
  /** A row's fix or menu item, e.g. ("linear", "reconnect"). */
  onAction: (id: string, action: string) => void;
  /** Turns a feeder on or off; without it a feeder row shows no switch. */
  onFeeder?: ((id: string, on: boolean) => void) | undefined;
  /** The next page of extensions, when there is one. */
  more?: LoadMoreProps | undefined;
};

const COLS = 'grid-cols-[28px_minmax(0,1fr)_168px_120px_104px]';

const Row = ({
  extension,
  selected,
  ruled,
  ...props
}: { extension: Extension; selected: boolean; ruled: boolean } & Omit<
  ExtensionListProps,
  'extensions' | 'selectedId' | 'stale'
> & { stale: boolean }) => (
  <li
    aria-current={selected || undefined}
    className={cn(
      'relative grid min-h-14 items-center gap-x-3.5 rounded-[8px] px-3',
      COLS,
      selected ? 'bg-selected' : 'hover-fine:hover:bg-hover',
      ruled &&
        'before:pointer-events-none before:absolute before:start-13.5 before:end-3 before:top-0 before:border-t before:border-dashed before:border-rule',
    )}
  >
    <LogoTile logo={extension.logo} />
    <span className="min-w-0">
      <button
        type="button"
        disabled={props.stale}
        onClick={() => {
          props.onOpen(extension.id);
        }}
        className="block w-full cursor-pointer truncate border-0 bg-transparent p-0 text-start text-body font-medium text-ink outline-none after:absolute after:inset-0 after:rounded-[8px] focus-visible:after:ring-2 focus-visible:after:ring-focus focus-visible:after:ring-inset disabled:cursor-default"
      >
        {extension.name}
      </button>
      <span className="block truncate text-meta text-muted">{extension.sub}</span>
    </span>
    <span className={cn('min-w-0')}>
      <HealthMark health={extension.health} />
    </span>
    <span className={cn('truncate text-meta text-muted')}>{extension.lastSignal}</span>
    <span className="relative z-1 flex items-center justify-end gap-1.5">
      <RowEnd extension={extension} {...props} />
    </span>
  </li>
);

/** Every extension in edgar.config.ts, grouped by what it does, each with its status and one fix. */
export const ExtensionList = ({
  extensions,
  selectedId,
  stale = false,
  more,
  ...props
}: ExtensionListProps) => {
  const [closed, setClosed] = useState<ReadonlySet<ExtensionKind>>(new Set());
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
      {ORDER.map((kind) => {
        const rows = extensions.filter((extension) => extension.kind === kind);
        if (rows.length === 0) return null;
        const open = !closed.has(kind);
        const at = rows.findIndex((row) => row.id === selectedId);
        return (
          <section key={kind} aria-label={GROUPS[kind]}>
            <h2 className="m-0 mt-2">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => {
                  const next = new Set(closed);
                  if (!next.delete(kind)) next.add(kind);
                  setClosed(next);
                }}
                className="flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent px-2 text-start text-body font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <Icon
                  icon={open ? ArrowDown01Icon : ArrowRight01Icon}
                  size={14}
                  className="text-faint"
                />
                {GROUPS[kind]}
                <span className="text-meta font-normal text-muted">{rows.length}</span>
              </button>
            </h2>
            {open ? (
              <ul className="m-0 list-none p-0">
                {rows.map((extension, i) => (
                  <Row
                    key={extension.id}
                    extension={extension}
                    selected={i === at}
                    ruled={i > 0 && i !== at && i - 1 !== at}
                    stale={stale}
                    {...props}
                  />
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
      {more === undefined ? null : <LoadMore {...more} />}
    </div>
  );
};
