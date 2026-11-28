import { Field as BaseField } from '@base-ui/react/field';
import type { ComponentPropsWithRef } from 'react';
import { cn, type Styled } from '#ui/styling/index';

export type FieldRootProps = Styled<ComponentPropsWithRef<typeof BaseField.Root>>;

const FieldRoot = ({ className, ...props }: FieldRootProps) => (
  <BaseField.Root className={cn('flex min-w-0 flex-col gap-1.5', className)} {...props} />
);

export type FieldLabelProps = Styled<ComponentPropsWithRef<typeof BaseField.Label>>;

const FieldLabel = ({ className, ...props }: FieldLabelProps) => (
  <BaseField.Label
    className={cn(
      'text-meta font-medium text-ink select-none data-[disabled]:opacity-50',
      className,
    )}
    {...props}
  />
);

export type FieldDescriptionProps = Styled<ComponentPropsWithRef<typeof BaseField.Description>>;

const FieldDescription = ({ className, ...props }: FieldDescriptionProps) => (
  <BaseField.Description className={cn('m-0 text-meta text-muted', className)} {...props} />
);

export type FieldErrorProps = Styled<ComponentPropsWithRef<typeof BaseField.Error>>;

/** Shown whenever rendered: callers pass the message from their own form state. */
const FieldError = ({ className, match = true, ...props }: FieldErrorProps) => (
  <BaseField.Error
    match={match}
    className={cn('m-0 text-meta font-medium text-bad', className)}
    {...props}
  />
);

export const Field = {
  Root: FieldRoot,
  Label: FieldLabel,
  Description: FieldDescription,
  Error: FieldError,
};
