import type { OutputOf } from '@edgar/contracts';
import type { Release, ReleaseNoteRow } from '@edgar/ui/screens';
import { whenOf } from './runs';

type Page = OutputOf<'releases'>;
type Note = Page['releases'][number]['notes'][number];

/** The words each risk shows before its reason. */
const risks = {
  low: 'Low risk',
  medium: 'Medium risk',
  high: 'High risk',
} as const satisfies Record<NonNullable<Note['impact']>['risk'], string>;

/**
 * Keeps an address from a card only when it is a web page, so text from outside never becomes a script or data link.
 * @param url The address as edgard sends it.
 * @returns The address, or undefined for any scheme but http and https.
 */
export function linkOf(url: string): string | undefined {
  return URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? url : undefined;
}

/**
 * Maps one card of a release's notes to its row, every field as plain text.
 * @param note The note as edgard sends it.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The row; a run that kept no plan has no change or impact.
 */
export function noteOf(note: Note, now: Date, zone: string): ReleaseNoteRow {
  return {
    key: note.runId,
    why: note.why,
    card: { label: note.card.key ?? 'Card', href: linkOf(note.card.url) },
    pull: { label: `#${note.pull.number}`, href: linkOf(note.pull.url) },
    merged: whenOf(note.mergedAt, now, zone),
    changed: note.changed ?? undefined,
    impact: note.impact === null ? undefined : `${risks[note.impact.risk]}: ${note.impact.reason}`,
    breaking: note.breaking,
    migration: note.migration ?? undefined,
  };
}

/**
 * Counts a release's cards and the breaking ones among them.
 * @param notes The release's notes.
 * @returns "No cards", "1 card" or "3 cards, 1 breaking".
 */
function summaryOf(notes: readonly Note[]): string {
  if (notes.length === 0) return 'No cards';
  const cards = notes.length === 1 ? '1 card' : `${notes.length} cards`;
  const breaking = notes.filter((note) => note.breaking).length;
  return breaking === 0 ? cards : `${cards}, ${breaking} breaking`;
}

/**
 * Maps one page of a project's releases to the Releases list, in the order edgard sends: newest release first, breaking cards first.
 * @param page The page as edgard sends it.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The releases, each with its short commit, environment, first deploy, tally and cards.
 */
export function releasesOf(page: Page, now: Date, zone: string): readonly Release[] {
  return page.releases.map((release) => ({
    key: `${release.environment}:${release.commit}`,
    commit: { short: release.commit.slice(0, 7), full: release.commit },
    environment: release.environment,
    deployed: whenOf(release.deployedAt, now, zone),
    summary: summaryOf(release.notes),
    notes: release.notes.map((note) => noteOf(note, now, zone)),
  }));
}
