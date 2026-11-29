import {
  DASHED_RULE,
  LoadMore,
  type LoadMoreProps,
  PropertyList,
  type Property,
  ShowMore,
  StatusChip,
  Ticket,
} from '#ui/data-display/index';
import { cn } from '#ui/styling/index';
import type { Release, ReleaseNoteRow } from './types';

/** Text past this many characters or lines opens clamped, with Show more. */
const LONG_CHARACTERS = 240;
const LONG_LINES = 3;

const isLong = (text: string) =>
  text.length > LONG_CHARACTERS || text.split('\n').length > LONG_LINES;

/** Card text as text: line breaks kept, clamped to three lines until opened. */
const LongText = ({ text }: { text: string }) => (
  <ShowMore long={isLong(text)}>
    {(open) => (
      <span
        className={cn('block break-words whitespace-pre-line text-text', !open && 'line-clamp-3')}
      >
        {text}
      </span>
    )}
  </ShowMore>
);

const propertiesOf = (note: ReleaseNoteRow): readonly Property[] => [
  ...(note.changed === undefined
    ? []
    : [{ label: 'Changed', value: <LongText text={note.changed} /> }]),
  ...(note.impact === undefined
    ? []
    : [{ label: 'Impact', value: <LongText text={note.impact} /> }]),
  ...(note.migration === undefined
    ? []
    : [{ label: 'Migration', value: <LongText text={note.migration} /> }]),
];

/** One card: Breaking when it is, why it changed, its card and pull request, then what changed, its impact and the migration. */
const NoteRow = ({ note, ruled }: { note: ReleaseNoteRow; ruled: boolean }) => {
  const properties = propertiesOf(note);
  return (
    <li className={cn('relative flex flex-col gap-1 px-2.5 py-2.5', ruled && DASHED_RULE)}>
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
        {note.breaking ? <StatusChip state="failed" label="Breaking" size="sm" /> : null}
        <h3 className="m-0 min-w-0 flex-1 truncate text-body font-medium text-ink">{note.why}</h3>
        <Ticket id={note.card.label} href={note.card.href} />
        <Ticket id={note.pull.label} href={note.pull.href} />
        <span className="text-meta whitespace-nowrap text-muted">Merged {note.merged}</span>
      </div>
      {properties.length === 0 ? null : <PropertyList items={properties} />}
    </li>
  );
};

/** A release: its commit, environment, first deploy and tally, then its cards under dashed rules. */
const ReleaseSection = ({ release }: { release: Release }) => (
  <section aria-label={`Release ${release.commit.short} in ${release.environment}`}>
    <header className="flex h-9 items-center gap-2 px-2.5 text-meta text-muted">
      <h2 title={release.commit.full} className="m-0 font-mono text-meta font-medium text-ink">
        {release.commit.short}
      </h2>
      <span>{release.environment}</span>
      <span className="text-faint" aria-hidden="true">
        ·
      </span>
      <span className="whitespace-nowrap">Deployed {release.deployed}</span>
      <span className="ms-auto whitespace-nowrap tabular-nums">{release.summary}</span>
    </header>
    {release.notes.length === 0 ? (
      <p className="m-0 px-2.5 pb-2 text-body text-muted">No card shipped in this release.</p>
    ) : (
      <ul className="m-0 list-none p-0">
        {release.notes.map((note, i) => (
          <NoteRow key={note.key} note={note} ruled={i > 0} />
        ))}
      </ul>
    )}
  </section>
);

export type ReleaseListProps = {
  releases: readonly Release[];
  /** The next page of releases, when there is one. */
  more?: LoadMoreProps | undefined;
};

/** Every release loaded, newest first, then Load more while there are older ones. */
export const ReleaseList = ({ releases, more }: ReleaseListProps) => (
  <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-6">
    {releases.map((release) => (
      <ReleaseSection key={release.key} release={release} />
    ))}
    {more === undefined ? null : <LoadMore {...more} />}
  </div>
);
