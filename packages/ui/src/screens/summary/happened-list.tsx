export type Happened = { readonly text: string; readonly ago: string };

/** "What happened so far": newest first, each line with how long ago. */
export const HappenedList = ({ items }: { items: readonly Happened[] }) => (
  <div>
    <h3 className="m-0 mb-1.5 text-meta font-medium text-muted">What happened so far</h3>
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((item) => (
        <li
          key={item.text}
          className="flex gap-2 text-body text-ink before:mt-[9px] before:size-[3px] before:shrink-0 before:rounded-full before:bg-faint"
        >
          <span className="min-w-0 flex-1">{item.text}</span>
          <span className="text-meta leading-5 whitespace-nowrap text-muted">{item.ago}</span>
        </li>
      ))}
    </ul>
  </div>
);
