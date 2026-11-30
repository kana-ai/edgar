import { Select as BaseSelect } from '@base-ui/react/select';
import type { ReactNode } from 'react';
import { ArrowDown01Icon, Icon, Tick02Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';

export type SelectOption = {
  readonly value: string;
  readonly label: string;
  /** A muted second line, e.g. what a role can do. */
  readonly description?: string | undefined;
  readonly disabled?: boolean | undefined;
};

export type SelectSize = 'md' | 'sm';

const SIZES = {
  md: 'h-8 rounded-lg',
  sm: 'h-7 rounded-control',
} as const satisfies Record<SelectSize, string>;

export type SelectProps = {
  /** Names the control for screen readers. */
  label: string;
  value: string;
  options: readonly SelectOption[];
  onValueChange: (value: string) => void;
  /** A closing line under the options, e.g. why the others are off. */
  note?: ReactNode | undefined;
  size?: SelectSize | undefined;
  /** What the trigger says while no option is picked. */
  placeholder?: string | undefined;
  defaultOpen?: boolean | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
};

/** One value from a short list; the trigger matches Input, the list can say why an option is off. */
export const Select = ({
  label,
  value,
  options,
  onValueChange,
  note,
  size = 'md',
  placeholder,
  defaultOpen = false,
  disabled = false,
  className,
}: SelectProps) => (
  <BaseSelect.Root
    value={value === '' ? null : value}
    items={options}
    defaultOpen={defaultOpen}
    disabled={disabled}
    onValueChange={(next: string | null) => {
      if (next !== null) onValueChange(next);
    }}
  >
    <BaseSelect.Trigger
      aria-label={label}
      className={cn(
        'flex w-60 min-w-0 cursor-pointer items-center gap-1.5 border-0 bg-panel ps-2.5 pe-2 text-start font-sans text-body text-ink outline-none inset-ring-[0.5px] inset-ring-faint',
        'transition-shadow duration-140 ease-arrive motion-reduce:transition-none',
        'focus-visible:inset-ring-1 focus-visible:inset-ring-focus focus-visible:ring-3 focus-visible:ring-focus/18',
        'data-[popup-open]:inset-ring-1 data-[popup-open]:inset-ring-focus data-[popup-open]:ring-3 data-[popup-open]:ring-focus/18',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
        SIZES[size],
        className,
      )}
    >
      <BaseSelect.Value
        placeholder={placeholder}
        className="min-w-0 flex-1 truncate data-[placeholder]:text-muted"
      />
      <BaseSelect.Icon className="inline-flex text-muted">
        <Icon icon={ArrowDown01Icon} size={14} />
      </BaseSelect.Icon>
    </BaseSelect.Trigger>
    <BaseSelect.Portal>
      <BaseSelect.Positioner
        alignItemWithTrigger={false}
        align="start"
        sideOffset={4}
        className="z-50 outline-none"
      >
        <BaseSelect.Popup
          className={cn(
            'max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-card bg-panel p-1 shadow-pop outline-none',
            'transition-[opacity,scale] duration-150 ease-arrive motion-reduce:transition-none',
            'data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0',
            note === undefined ? undefined : 'w-80',
          )}
        >
          <BaseSelect.List>
            {options.map((option) => (
              <BaseSelect.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="grid cursor-default grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 rounded-lg px-2.5 py-1.5 text-body text-ink outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:text-muted data-[highlighted]:bg-hover"
              >
                <BaseSelect.ItemIndicator className="inline-flex h-5 items-center">
                  <Icon icon={Tick02Icon} size={14} />
                </BaseSelect.ItemIndicator>
                <span className="col-start-2 min-w-0">
                  <BaseSelect.ItemText
                    className={cn('block', option.description !== undefined && 'font-medium')}
                  >
                    {option.label}
                  </BaseSelect.ItemText>
                  {option.description === undefined ? null : (
                    <span className="block text-meta text-muted">{option.description}</span>
                  )}
                </span>
              </BaseSelect.Item>
            ))}
          </BaseSelect.List>
          {note === undefined ? null : (
            <>
              <div className="mx-1.5 my-1 h-px bg-line" />
              <div className="flex gap-2 px-2.5 pt-2 pb-1.5 text-meta leading-[18px] text-text">
                {note}
              </div>
            </>
          )}
        </BaseSelect.Popup>
      </BaseSelect.Positioner>
    </BaseSelect.Portal>
  </BaseSelect.Root>
);
