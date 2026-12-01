import type { ScreenCompare, ScreenContext } from '#ui/screens/document/types';
import { MarkdownText } from './markdown';

/**
 * Finds the lines a text adds over the one before it, line by line: a line counts as kept while the first text still has one like it.
 * @param before The text written first.
 * @param after The text shown now.
 * @returns The places in `after` of the lines it adds.
 */
export const addedLines = (before: string, after: string): ReadonlySet<number> => {
  const left = new Map<string, number>();
  for (const line of before.split('\n')) left.set(line.trim(), (left.get(line.trim()) ?? 0) + 1);
  const added = new Set<number>();
  after.split('\n').forEach((line, at) => {
    const key = line.trim();
    const count = left.get(key) ?? 0;
    if (count > 0) left.set(key, count - 1);
    else if (key !== '') added.add(at);
  });
  return added;
};

/**
 * Two texts side by side, the one shown now first with what it adds marked, then the one written first; one under the other on a phone.
 * @param props The block and the page's context.
 * @returns The block.
 */
export const CompareBlock = ({
  compare,
  context,
}: {
  compare: ScreenCompare;
  context: ScreenContext;
}) => (
  <div className="flex min-w-0 flex-col gap-3">
    <p className="m-0 text-meta text-muted">
      <mark className="rounded-[3px] bg-ok-soft px-0.5 text-text">Marked</mark> lines are new.
    </p>
    <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
      {[
        { side: compare.after, marked: addedLines(compare.before.text, compare.after.text) },
        { side: compare.before, marked: undefined },
      ].map(({ side, marked }) => (
        <section key={side.label} aria-label={side.label} className="flex min-w-0 flex-col gap-1">
          <h3 className="m-0 text-meta font-normal text-muted">{side.label}</h3>
          <MarkdownText text={side.text} context={context} marked={marked} />
        </section>
      ))}
    </div>
  </div>
);
