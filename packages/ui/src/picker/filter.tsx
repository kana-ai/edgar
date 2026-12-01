import { type ReactNode, useState } from 'react';
import { Button } from '#ui/button/index';
import { Add01Icon, ArrowDown01Icon, Cancel01Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { Popover } from '#ui/surfaces/index';
import { PickOne } from './pick-one';

/** A filter's pill and the panel that sets it. */
export type FilterChipProps = {
  /** The filter's name, e.g. "Project". */
  label: string;
  /** The words of the value set; left out while the filter is off. */
  value?: string | undefined;
  /** The panel's heading; "Filter by project" when left out. */
  title?: string | undefined;
  /** Sets the value picked in the panel; the panel closes after it. */
  onApply: () => void;
  /** Nothing is picked yet, so Apply would set nothing. */
  applyDisabled?: boolean | undefined;
  /** Clears the filter from the pill's cross. */
  onClear: () => void;
  /** Called as the panel opens or closes, e.g. to start the pick again from the value set. */
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Starts with the panel open, for stories and tests. */
  defaultOpen?: boolean | undefined;
  /** The picker inside the panel. */
  children: ReactNode;
};

const PILL =
  'inline-flex h-7 items-center rounded-pill text-body whitespace-nowrap transition-colors duration-140 ease-arrive motion-reduce:transition-none';
const PART =
  'inline-flex h-full cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-inherit outline-none focus-visible:ring-2 focus-visible:ring-focus';

/**
 * A filter as a pill: dashed with a plus while off, solid with a cross, its name, a bar, its value and a chevron once set. The pill opens a panel with a heading, the picker and Apply.
 * @param props The filter's name and value, the panel's heading and picker, and its handlers.
 * @returns The pill and its panel.
 */
export const FilterChip = ({
  label,
  value,
  title,
  onApply,
  applyDisabled = false,
  onClear,
  onOpenChange,
  defaultOpen = false,
  children,
}: FilterChipProps) => {
  const [open, setOpen] = useState(defaultOpen);
  const applied = value !== undefined && value !== '';
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return (
    <Popover.Root open={open} onOpenChange={change}>
      <span
        data-applied={applied || undefined}
        className={cn(
          PILL,
          applied
            ? 'border border-solid border-primary text-ink'
            : 'border border-dashed border-faint text-muted hover-fine:hover:border-muted hover-fine:hover:text-ink',
        )}
      >
        {applied ? (
          <button
            type="button"
            aria-label={`Clear the ${label.toLowerCase()} filter`}
            onClick={onClear}
            className={cn(PART, 'rounded-s-pill ps-2 pe-1 text-muted hover-fine:hover:text-ink')}
          >
            <Icon icon={Cancel01Icon} size={14} />
          </button>
        ) : null}
        <Popover.Trigger className={cn(PART, 'rounded-pill', applied ? 'ps-0.5 pe-2' : 'px-2.5')}>
          {applied ? null : <Icon icon={Add01Icon} size={14} />}
          <span className="font-medium">{label}</span>
          {applied ? (
            <>
              <span aria-hidden="true" className="h-3 w-px bg-rule" />
              <span className="max-w-48 truncate font-medium">{value}</span>
              <Icon icon={ArrowDown01Icon} size={14} className="text-muted" />
            </>
          ) : null}
        </Popover.Trigger>
      </span>
      <Popover.Popup>
        <div className="flex flex-col gap-3">
          <Popover.Title>{title ?? `Filter by ${label.toLowerCase()}`}</Popover.Title>
          <div className="min-w-0">{children}</div>
          <Button
            variant="primary"
            disabled={applyDisabled}
            onClick={() => {
              onApply();
              change(false);
            }}
            className="w-full justify-center"
          >
            Apply
          </Button>
        </div>
      </Popover.Popup>
    </Popover.Root>
  );
};

/** A row of filter pills with Clear filters once one is set, and an optional tally at its end. */
export type FilterRowProps = {
  /** The filter pills. */
  children: ReactNode;
  /** At least one filter is set, so Clear filters shows. */
  active: boolean;
  /** Clears every filter at once. */
  onClearAll: () => void;
  /** The tally at the row's end, e.g. "312 runs". */
  end?: ReactNode | undefined;
  className?: string | undefined;
};

/**
 * Lays out filter pills on one wrapping row, Clear filters as a link after them, and a tally at the end.
 * @param props The pills, whether one is set, the clear handler and the tally.
 * @returns The row.
 */
export const FilterRow = ({ children, active, onClearAll, end, className }: FilterRowProps) => (
  <div className={cn('flex flex-wrap items-center gap-2', className)}>
    {children}
    {active ? (
      <button
        type="button"
        onClick={onClearAll}
        className="h-7 cursor-pointer rounded-control border-0 bg-transparent px-1 text-body font-medium text-ink outline-none hover-fine:hover:underline focus-visible:ring-2 focus-visible:ring-focus"
      >
        Clear filters
      </button>
    ) : null}
    {end === undefined ? null : (
      <span className="ms-auto text-meta whitespace-nowrap text-muted tabular-nums">{end}</span>
    )}
  </div>
);

/** One choice a pick filter offers. */
export type PickChoice = { readonly value: string; readonly label: string };

export type PickFilterProps = {
  label: string;
  placeholder: string;
  value: string | undefined;
  /** The words the pill shows for the value set; the value itself when left out. */
  shown?: string | undefined;
  choices: readonly PickChoice[];
  onPick: (value: string) => void;
  onClear: () => void;
};

/**
 * A filter that picks one value, as on Runs: its panel starts from the value set, and Apply sets the value picked.
 * @param props The filter's name, its value, its choices and its handlers.
 * @returns The pill.
 */
export const PickFilter = ({
  label,
  placeholder,
  value,
  shown,
  choices,
  onPick,
  onClear,
}: PickFilterProps) => {
  const [draft, setDraft] = useState(value ?? '');
  return (
    <FilterChip
      label={label}
      value={shown ?? value}
      applyDisabled={draft === '' || draft === value}
      onOpenChange={(open) => {
        if (open) setDraft(value ?? '');
      }}
      onApply={() => {
        onPick(draft);
      }}
      onClear={onClear}
    >
      <PickOne
        label={label}
        value={draft}
        options={choices}
        onValueChange={setDraft}
        placeholder={placeholder}
      />
    </FilterChip>
  );
};
