import { useMemo } from 'react';
import { Transcript } from '#ui/data-display/index';

/**
 * What an item said, as the run page draws its log: a dark terminal with numbered lines, search, timestamps, wrap and full screen that fills the rest of the panel and scrolls on its own; nothing when it said nothing.
 * @param props The text, and the clock it came in at.
 * @returns The log, or nothing.
 */
export const WhatItSaid = ({ text, time }: { text: string; time: string }) => {
  const turns = useMemo(
    () => [{ id: 'said', kind: 'model' as const, who: 'Item', stage: 'Item', text, time }],
    [text, time],
  );
  return text === '' ? null : (
    <Transcript title="What it said" times={false} turns={turns} className="min-h-64" />
  );
};
