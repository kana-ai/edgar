import { Switch as BaseSwitch } from '@base-ui/react/switch';
import type { ComponentPropsWithRef } from 'react';
import { cn, type Styled } from '#ui/styling/index';

export type SwitchProps = Styled<ComponentPropsWithRef<typeof BaseSwitch.Root>>;

/** An on/off control; name it with `aria-label` or a wrapping label, read it with `onCheckedChange`. */
export const Switch = ({ className, ...props }: SwitchProps) => (
  <BaseSwitch.Root
    className={cn(
      'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-pill bg-faint p-0.5 outline-none transition-colors duration-140 ease-arrive motion-reduce:transition-none focus-visible:ring-3 focus-visible:ring-focus/40 data-[checked]:bg-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
      className,
    )}
    {...props}
  >
    <BaseSwitch.Thumb className="size-4 rounded-pill bg-panel shadow-card transition-transform duration-140 ease-arrive motion-reduce:transition-none data-[checked]:translate-x-4" />
  </BaseSwitch.Root>
);
