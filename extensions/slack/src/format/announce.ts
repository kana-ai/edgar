import { changeWords, type Notice, type NoticeCard } from '@edgar/core';
import { behalf, escaped, fromSource, link, pullBullets, riskBlock } from './markup';

/** A notice that announces pull requests: ready for review, or a review done. */
export type Announced = Extract<Notice, { readonly kind: 'pulls_ready' | 'review_done' }>;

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
 * What a change is: its kind, its summary and where it came from in plain words, as `Bug-fix: summary (source)`, as earlier versions wrote it; a ready pull request is summed up by its notice, a review done by the title of its first pull request, as its announcement was, or by its card's title when it lists none.
 * @param notice The pulls ready or review done notice.
 * @returns The words, escaped.
 */
function changeLine(notice: Announced): string {
  const kind = notice.change === undefined ? '' : changeWords[notice.change];
  const summary =
    notice.kind === 'pulls_ready'
      ? notice.summary
      : (notice.pulls[0]?.title ?? notice.card?.title ?? '');
  const said = escaped(summary.trim());
  const what = kind !== '' && said !== '' ? `${kind}: ${said}` : kind || said;
  const where = fromSource(notice.source ?? notice.card?.source, notice.card?.finding);
  return `${what}${where}`.trim();
}

/**
 * Writes an announcement: whose request, the card and the change, every pull request, marked a draft when it stays one, then the merge risk; a review done ends with what the review did.
 * @param notice The pulls ready or review done notice.
 * @param mention The Slack user id of whoever asked, when Slack knows them.
 * @returns The message text.
 */
export function announcement(notice: Announced, mention: string | undefined): string {
  const draft = notice.kind === 'pulls_ready' && notice.draft === true;
  const done = notice.kind === 'review_done' ? escaped(notice.summary.trim()) : '';
  const parts = [
    headline(notice.card, changeLine(notice)),
    pullBullets(notice.pulls, draft),
    riskBlock(notice.risk).trimStart(),
    done,
  ];
  return behalf(notice.behalf, mention) + parts.filter((part) => part !== '').join('\n');
}
