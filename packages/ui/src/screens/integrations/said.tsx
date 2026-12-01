import { ShowMore } from '#ui/data-display/index';
import { cn } from '#ui/styling/index';

/** Text past this many characters or lines opens clamped, with Show more. */
const LONG_CHARACTERS = 480;
const LONG_LINES = 6;

/**
 * What an item said, as text: line breaks kept, clamped to six lines behind Show more when it runs long; nothing when it said nothing.
 * @param props The text.
 * @returns The section, or nothing.
 */
export const WhatItSaid = ({ text }: { text: string }) =>
  text === '' ? null : (
    <section aria-label="What it said">
      <h3 className="m-0 mb-1 text-meta font-normal text-muted">What it said</h3>
      <ShowMore long={text.length > LONG_CHARACTERS || text.split('\n').length > LONG_LINES}>
        {(open) => (
          <p
            className={cn(
              'm-0 text-body break-words whitespace-pre-line text-text',
              !open && 'line-clamp-6',
            )}
          >
            {text}
          </p>
        )}
      </ShowMore>
    </section>
  );
