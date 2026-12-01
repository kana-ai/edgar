import type { ReactNode } from 'react';
import { ActionRow } from '#ui/screens/document/actions/button';
import { Cell } from '#ui/screens/document/cell';
import type { ScreenContext, ScreenRailSection } from '#ui/screens/document/types';
import { cn } from '#ui/styling/index';

/** The dashed rule above every rail row but the first, edge to edge. */
const RULE =
  'before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:border-t before:border-dashed before:border-rule';

/**
 * The rail: label and value rows under dashed rules; a titled section lists its rows as short lines, label left and value right; then each section's buttons.
 * @param props The sections and the page's context.
 * @returns The rail.
 */
const Rail = ({
  sections,
  context,
}: {
  sections: readonly ScreenRailSection[];
  context: ScreenContext;
}) => (
  <aside aria-label="Details" className="flex min-w-0 flex-col">
    {sections.map((section, place) => (
      <section
        key={section.title ?? place}
        aria-label={section.title}
        className={cn(
          'relative flex flex-col',
          section.title !== undefined && 'pb-2',
          place > 0 && RULE,
        )}
      >
        {section.title === undefined ? null : (
          <h3 className="m-0 pt-2.5 pb-1 text-meta font-normal text-muted">{section.title}</h3>
        )}
        {section.rows.map((row, index) =>
          section.title === undefined ? (
            <div
              key={row.label}
              className={cn('relative flex flex-col gap-0.5 py-2.5', index > 0 && RULE)}
            >
              <span className="text-meta text-muted">{row.label}</span>
              <span className="flex min-w-0 items-center gap-1.5 text-body text-ink">
                <Cell cell={row.value} context={context} wrap />
              </span>
            </div>
          ) : (
            <div key={row.label} className="flex h-7 items-center justify-between gap-2">
              <span className="min-w-0 truncate text-body text-ink">{row.label}</span>
              <Cell cell={row.value} context={context} />
            </div>
          ),
        )}
        {section.actions === undefined ? null : (
          <div className="pt-1 pb-2.5">
            <ActionRow actions={section.actions} context={context} />
          </div>
        )}
      </section>
    ))}
  </aside>
);

/**
 * A main column with a 264px rail of details beside it; on a phone the rail goes under the main column. Filling the page on a wide screen, the heading stays put while the main blocks and the rail each scroll on their own.
 * @param props The heading over the main column, its blocks, the rail, whether it fills the page and the page's context.
 * @returns The split.
 */
export const SplitBlock = ({
  heading,
  rail,
  fill,
  context,
  children,
}: {
  heading: ReactNode;
  rail: readonly ScreenRailSection[];
  fill: boolean;
  context: ScreenContext;
  children: ReactNode;
}) => (
  <div
    className={cn(
      'grid grid-cols-1 gap-x-10 gap-y-6 md:grid-cols-[minmax(0,1fr)_264px]',
      fill && 'md:h-full md:min-h-0 md:grid-rows-[minmax(0,1fr)]',
    )}
  >
    <div className="flex min-w-0 flex-col gap-4 md:min-h-0">
      {heading}
      <div className={cn('flex min-w-0 flex-col gap-4', fill && 'md:min-h-0 md:overflow-y-auto')}>
        {children}
      </div>
    </div>
    <div className={cn('min-w-0', fill && 'md:min-h-0 md:overflow-y-auto')}>
      <Rail sections={rail} context={context} />
    </div>
  </div>
);
