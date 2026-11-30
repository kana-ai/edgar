import { Field as BaseField } from '@base-ui/react/field';
import { Input as BaseInput } from '@base-ui/react/input';
import type { ComponentPropsWithRef } from 'react';
import { cn, type Styled } from '#ui/styling/index';

const CONTROL =
  'w-full min-w-0 rounded-[10px] bg-panel px-3 font-sans text-body text-ink outline-none inset-ring-[0.5px] inset-ring-faint placeholder:text-muted transition-shadow duration-140 ease-arrive motion-reduce:transition-none focus:inset-ring-1 focus:inset-ring-focus focus:ring-3 focus:ring-focus/18 data-[invalid]:inset-ring-1 data-[invalid]:inset-ring-bad data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50';

export type InputProps = Styled<ComponentPropsWithRef<typeof BaseInput>>;

export const Input = ({ className, ...props }: InputProps) => (
  <BaseInput className={cn(CONTROL, 'h-10', className)} {...props} />
);

export type TextAreaProps = Styled<
  Omit<ComponentPropsWithRef<typeof BaseField.Control>, 'render' | 'type'>
> & {
  rows?: number | undefined;
};

/** Read the text with `onValueChange`; the control renders a textarea inside the field. */
export const TextArea = ({ rows = 3, className, ...props }: TextAreaProps) => (
  <BaseField.Control
    render={<textarea rows={rows} />}
    className={cn(CONTROL, 'block min-h-19 resize-y py-2.5 leading-5', className)}
    {...props}
  />
);
