import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Kbd } from '#ui/button/index';
import { cn } from '#ui/styling/index';

export type RadioChoice = {
  readonly value: string;
  readonly label: string;
  readonly description?: string | undefined;
  /** A small tag after the label, e.g. "Recommended". */
  readonly badge?: string | undefined;
};

export type RadioListProps = {
  /** Names the group for screen readers, e.g. "Role". */
  label: string;
  value: string;
  choices: readonly RadioChoice[];
  onValueChange: (value: string) => void;
  /** Ends each of the first nine rows with its number as a quiet keycap, for screens where that key picks it. */
  numbered?: boolean | undefined;
  className?: string | undefined;
};

/**
 * One choice from a few, each with a line saying what it means; the chosen row is filled.
 * @param props The group's name, the chosen value, the choices, the change handler and whether rows show their number key.
 * @returns The radio list.
 */
export const RadioList = ({
  label,
  value,
  choices,
  onValueChange,
  numbered = false,
  className,
}: RadioListProps) => (
  <RadioGroup
    aria-label={label}
    value={value}
    onValueChange={(next: unknown) => {
      if (typeof next === 'string') onValueChange(next);
    }}
    className={cn('flex flex-col rounded-card p-1 inset-ring-[0.5px] inset-ring-line', className)}
  >
    {choices.map((choice, index) => (
      <label
        key={choice.value}
        className={cn(
          'grid cursor-pointer gap-x-2.5 rounded-[9px] px-3 py-2.5 has-[[data-checked]]:bg-wash',
          numbered ? 'grid-cols-[20px_minmax(0,1fr)_auto]' : 'grid-cols-[20px_minmax(0,1fr)]',
        )}
      >
        <Radio.Root
          value={choice.value}
          className="mt-0.5 size-4 cursor-pointer rounded-full border-0 bg-transparent p-0 inset-ring-1 inset-ring-faint outline-none focus-visible:ring-2 focus-visible:ring-focus data-[checked]:inset-ring-5 data-[checked]:inset-ring-primary"
        />
        <span className="min-w-0">
          <span className="flex items-center gap-2 text-body font-medium text-ink">
            {choice.label}
            {choice.badge === undefined ? null : (
              <span className="inline-flex h-4.5 items-center rounded-chip bg-run-soft px-1.5 text-[11px] font-medium text-run">
                {choice.badge}
              </span>
            )}
          </span>
          {choice.description === undefined ? null : (
            <span className="block text-meta text-muted">{choice.description}</span>
          )}
        </span>
        {numbered && index < 9 ? (
          <span aria-hidden="true" className="self-center">
            <Kbd className="text-muted">{index + 1}</Kbd>
          </span>
        ) : null}
      </label>
    ))}
  </RadioGroup>
);
