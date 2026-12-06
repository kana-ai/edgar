import type { ChangeKind, Notice, NoticeCard } from '@edgar/core';
import { behalf, escaped, link, pullBullets, riskBlock } from './markup';

/** A notice that announces pull requests: ready for review, or a review done. */
export type Announced = Extract<Notice, { readonly kind: 'pulls_ready' | 'review_done' }>;

const changeWords = {
  bug_fix: 'Bug-fix',
  improvement: 'Improvement',
  security_fix: 'Security-fix',
  performance_fix: 'Performance-fix',
} as const satisfies Record<ChangeKind, string>;

/**
 * The first line: the card's short key linked, then what the change is, which is never a link; with no short key, what the change is stands alone.
 * @param card The card, if any.
 * @param what What the change is, already escaped.
 * @returns The headline.
 */
function headline(card: NoticeCard | undefined, what: string): string {
  const id = card?.id?.trim() ?? '';
  if (id === '') return what;
  return [link(card?.url, escaped(id)), what].filter((part) => part !== '').join(' - ');
}

/**
 * What a ready change is: its kind, its summary and where it came from in plain words, as `Bug-fix: summary (source)`, as earlier versions wrote it.
 * @param notice The pulls ready notice.
 * @returns The words, escaped.
 */
function readyLine(notice: Extract<Announced, { readonly kind: 'pulls_ready' }>): string {
  const where = escaped(notice.source?.trim().toLowerCase() ?? '');
  const kind = notice.change === undefined ? '' : changeWords[notice.change];
  const said = escaped(notice.summary.trim());
  const what = kind !== '' && said !== '' ? `${kind}: ${said}` : kind || said;
  return `${what}${where === '' ? '' : ` (${where})`}`.trim();
}

/**
 * Writes an announcement: whose request, the card and the change, every pull request, marked a draft when it stays one, then the merge risk.
 * @param notice The pulls ready or review done notice.
 * @param mention The Slack user id of whoever asked, when Slack knows them.
 * @returns The message text.
 */
export function announcement(notice: Announced, mention: string | undefined): string {
  const what = notice.kind === 'pulls_ready' ? readyLine(notice) : escaped(notice.summary.trim());
  const draft = notice.kind === 'pulls_ready' && notice.draft === true;
  const body = [headline(notice.card, what), pullBullets(notice.pulls, draft)].filter(
    (part) => part !== '',
  );
  return behalf(notice.behalf, mention) + body.join('\n') + riskBlock(notice.risk);
}
