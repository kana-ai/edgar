import { Button as BaseButton } from '@base-ui/react/button';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from '#ui/styling/index';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';
export type ButtonSize = 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-on-primary hover-fine:hover:bg-primary-hover',
  secondary: 'bg-panel text-ink shadow-card hover-fine:hover:bg-canvas',
  quiet: 'bg-transparent text-ink hover-fine:hover:bg-wash',
  danger: 'bg-bad text-on-bad hover-fine:hover:opacity-90',
};

const SIZES: Record<ButtonSize, string> = {
  md: 'h-7 gap-1.5 rounded-control px-2.5',
  lg: 'h-8.5 gap-1.5 rounded-[10px] ps-3 pe-2',
};

export type ButtonProps = Omit<ComponentPropsWithRef<typeof BaseButton>, 'className'> & {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  busy?: boolean | undefined;
  startIcon?: ReactNode | undefined;
  /** Icon-only buttons need a label for screen readers. */
  iconOnly?: { label: string } | undefined;
  className?: string | undefined;
};

export const Button = ({
  variant = 'secondary',
  size = 'md',
  busy = false,
  startIcon,
  iconOnly,
  disabled = false,
  children,
  className,
  ...props
}: ButtonProps) => {
  const hidden = busy ? 'opacity-0' : undefined;
  return (
    <BaseButton
      disabled={disabled || busy}
      focusableWhenDisabled={busy}
      aria-busy={busy || undefined}
      aria-label={iconOnly?.label}
      data-variant={variant}
      className={cn(
        'relative inline-flex shrink-0 cursor-pointer items-center justify-center border-0 font-sans text-body leading-none font-medium whitespace-nowrap select-none',
        'transition-[background-color,opacity,scale] duration-140 ease-arrive motion-safe:active:scale-97 motion-reduce:transition-none',
        'outline-none focus-visible:ring-2 focus-visible:ring-focus',
        /* A busy button is disabled to clicks but keeps its colour; only a truly disabled one fades. */
        'not-aria-busy:data-[disabled]:cursor-not-allowed not-aria-busy:data-[disabled]:opacity-50 aria-busy:cursor-progress',
        VARIANTS[variant],
        SIZES[size],
        iconOnly !== undefined && 'w-7 px-0',
        className,
      )}
      {...props}
    >
      {busy ? (
        <span className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
          <span className="size-3.5 rounded-full border-2 border-current border-e-transparent motion-safe:animate-spin" />
        </span>
      ) : null}
      {startIcon !== undefined ? (
        <span className={cn('inline-flex', hidden)} aria-hidden="true">
          {startIcon}
        </span>
      ) : null}
      {children !== undefined ? <span className={hidden}>{children}</span> : null}
    </BaseButton>
  );
};
