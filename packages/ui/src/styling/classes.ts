import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['label', 'meta', 'body', 'toast', 'section', 'title'] }],
      shadow: [{ shadow: ['card', 'pop', 'toast'] }],
      rounded: [{ rounded: ['chip', 'control', 'card', 'tray', 'pill'] }],
    },
  },
});

export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs));

/** A component's props with `className` narrowed to a string, the only form `cn` merges. */
export type Styled<T> = Omit<T, 'className'> & { className?: string | undefined };
