import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { cn } from '#ui/styling/index';

export type IconSize = 14 | 16 | 20;

export type IconProps = {
  icon: IconSvgElement;
  size?: IconSize | undefined;
  label?: string | undefined;
  className?: string | undefined;
};

export const Icon = ({ icon, size = 16, label, className }: IconProps) => (
  <HugeiconsIcon
    icon={icon}
    size={size}
    strokeWidth={1.5}
    className={cn('shrink-0', className)}
    {...(label === undefined ? { 'aria-hidden': true } : { 'aria-label': label, role: 'img' })}
  />
);
