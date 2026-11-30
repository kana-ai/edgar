import { Input as BaseInput } from '@base-ui/react/input';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn, type Styled } from '#ui/styling/index';

const BOX =
  'inline-flex h-8 w-60 min-w-0 items-center gap-1.5 rounded-lg bg-panel px-2.5 text-body text-muted inset-ring-[0.5px] inset-ring-faint transition-shadow duration-140 ease-arrive motion-reduce:transition-none focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18 data-[invalid]:inset-ring-1 data-[invalid]:inset-ring-bad data-[invalid]:ring-3 data-[invalid]:ring-bad/14';

export type InputGroupProps = Styled<ComponentPropsWithRef<typeof BaseInput>> & {
  /** Shown before the value, e.g. "$". */
  start?: ReactNode | undefined;
  /** Shown after the value, e.g. "USD a day". */
  end?: ReactNode | undefined;
  invalid?: boolean | undefined;
};

/** An input with a unit before or after its value in one field box; the units are hidden from assistive tech, so the label names them. */
export const InputGroup = ({
  start,
  end,
  invalid = false,
  className,
  ...props
}: InputGroupProps) => (
  <span data-invalid={invalid ? '' : undefined} className={cn(BOX, className)}>
    {start === undefined ? null : (
      <span aria-hidden="true" className="shrink-0">
        {start}
      </span>
    )}
    <BaseInput
      aria-invalid={invalid || undefined}
      className="h-full w-full min-w-0 flex-1 border-0 bg-transparent p-0 font-sans text-body text-ink tabular-nums outline-none placeholder:text-muted"
      {...props}
    />
    {end === undefined ? null : (
      <span aria-hidden="true" className="shrink-0 whitespace-nowrap">
        {end}
      </span>
    )}
  </span>
);
