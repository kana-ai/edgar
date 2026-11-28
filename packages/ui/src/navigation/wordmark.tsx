import { cn } from '#ui/styling/index';

export type WordmarkProps = {
  /** Name it when it stands alone; leave it out when a labelled link or heading wraps it. */
  label?: string | undefined;
  className?: string | undefined;
};

/** The EDGAR letters drawn as 22-unit strokes; A and the R leg are filled so their joins stay sharp. */
export const Wordmark = ({ label, className }: WordmarkProps) => (
  <svg
    viewBox="0 0 430 100"
    className={cn('h-3.5 w-15 overflow-visible', className)}
    {...(label === undefined ? { 'aria-hidden': true } : { 'aria-label': label, role: 'img' })}
  >
    <g
      fill="none"
      stroke="currentColor"
      strokeWidth={22}
      strokeLinecap="butt"
      strokeLinejoin="miter"
    >
      <path d="M60 11H11V89H60M11 50H54" />
      <path transform="translate(70 0)" d="M11 11H40C65 11 69 30 69 50C69 70 65 89 40 89H11Z" />
      <path
        transform="translate(160 0)"
        d="M71 30C66 17 56 11 44 11C24 11 11 26 11 50C11 74 24 89 44 89C62 89 73 78 73 60V52H46"
      />
      <path transform="translate(350 0)" d="M11 100V11H42C60 11 68 22 68 36C68 50 60 61 42 61H11" />
    </g>
    <g fill="currentColor">
      <path
        transform="translate(254 0)"
        fillRule="evenodd"
        d="M30 0H56L86 100H62L57 82H29L24 100H0ZM35 62H51L43 34Z"
      />
      <path transform="translate(350 0)" d="M36 61H60L76 100H52Z" />
    </g>
  </svg>
);
