import type { MergeRisk, NoticeContext, NoticePerson, NoticePull } from '@edgar/core';

/** The longest risk reason shown before it is cut at a word. */
const longestReason = 220;

/**
 * Escapes Slack's three control characters, so text a model or a person wrote is never read as markup.
 * @param text The text.
 * @returns The text with `&`, `<` and `>` escaped.
 */
export function escaped(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/**
 * Cuts a text longer than a limit at its last whole word and marks the cut with an ellipsis.
 * @param text The text.
 * @param longest The most characters kept before the ellipsis.
 * @returns The text, or its cut start followed by `…`.
 */
export function shortened(text: string, longest: number): string {
  return text.length <= longest ? text : `${text.slice(0, longest).replace(/\s+\S*$/, '')}…`;
}

/**
 * Builds a Slack link, or the bare text when there is nowhere to point it.
 * @param url Where it points, if anywhere.
 * @param text The text shown, already escaped.
 * @returns The link markup or the text.
 */
export function link(url: string | undefined, text: string): string {
  return url === undefined || url === '' ? text : `<${url}|${text}>`;
}

/**
 * Names a person by name, never by address: an address keeps only the part before the `@`.
 * @param person The person.
 * @returns Their name, escaped, or `somebody` when there is none.
 */
export function shownName(person: NoticePerson): string {
  const name = person.name.trim();
  const local = name.includes('@') ? name.slice(0, name.indexOf('@')).trim() : name;
  return escaped(local === '' ? 'somebody' : local);
}

/**
 * The line above an announcement saying whose request it was: a mention when Slack knows them, their name in bold otherwise.
 * @param person Who asked, if anybody.
 * @param mention Their Slack user id, when Slack knows them.
 * @returns The line with its newline, or nothing.
 */
export function behalf(person: NoticePerson | undefined, mention: string | undefined): string {
  if (mention !== undefined) return `_On behalf of <@${mention}>:_\n`;
  if (person === undefined) return '';
  const name = shownName(person);
  return name === 'somebody' ? '' : `_On behalf of *${name}*:_\n`;
}

/**
 * Labels a pull request by its path without the owner, such as `PR svc/pull/7`; anything else is the URL itself.
 * @param url The pull request's URL.
 * @returns The label.
 */
function pullLabel(url: string): string {
  const match = /^https?:\/\/[^/]+\/[^/]+\/(.+?)\/?$/.exec(url);
  return match?.[1] === undefined ? url : `PR ${match[1]}`;
}

/**
 * Lists the pull requests one bullet each, in merge order.
 * @param pulls The pull requests.
 * @returns The bullets, one per line.
 */
export function pullBullets(pulls: readonly NoticePull[]): string {
  return pulls.map((pull) => `• ${link(pull.url, escaped(pullLabel(pull.url)))}`).join('\n');
}

/**
 * Names a pull request by its repository and number, such as `acme/web#13`, linked.
 * @param pull The pull request.
 * @returns The link.
 */
export function pullName(pull: NoticePull): string {
  return link(pull.url, escaped(`${pull.repository}#${pull.number}`));
}

/**
 * The last line of every post: who wrote it, then each open pull request the message does not already show, then the run's page; the card is not named since every post shows it or sits under one that does.
 * shortcut: the writer is always EDGAR, since no setting names the workspace's agent; read it from that setting once one exists.
 * @param context What the notice knows of its run.
 * @param shown The pull requests the message already shows.
 * @returns The line.
 */
export function footer(context: NoticeContext | undefined, shown: readonly NoticePull[]): string {
  const seen = new Set(shown.map((pull) => pull.url));
  const pulls = (context?.pulls ?? []).filter((pull) => !seen.has(pull.url)).map(pullName);
  const run = context?.run === undefined ? [] : [link(context.run, 'Run')];
  return ['EDGAR', ...pulls, ...run].join(' · ');
}

/**
 * Tidies a model-written reason: one line, no bullet, brackets or full stop of its own, cut at a word.
 * @param reason The reason as written.
 * @returns The tidied reason, not yet escaped.
 */
function tidied(reason: string): string {
  const flat = reason
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[•*-]\s+/, '')
    .replace(/^\((.*)\)$/, '$1');
  return shortened(withoutEndStops(flat), longestReason);
}

/**
 * Drops the spaces and full stops at the end of a text, walking back from its end once.
 * @param text The text.
 * @returns The text without them.
 */
function withoutEndStops(text: string): string {
  let end = text.length;
  while (end > 0 && /[\s.]/.test(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

/**
 * The merge risk block at the end of an announcement; a low or unrated risk shows only its notices, and nothing without them.
 * @param risk The risk, if anybody judged it.
 * @returns The block with its leading newline, or nothing.
 */
export function riskBlock(risk: MergeRisk | undefined): string {
  if (risk === undefined) return '';
  const told = [
    ...new Set(risk.notices.map((notice) => notice.trim()).filter((notice) => notice !== '')),
  ];
  const rated = risk.level !== undefined && risk.level !== 'low';
  if (!rated && told.length === 0) return '';
  const reasons = rated ? risk.reasons.map(tidied) : [];
  const level = risk.level;
  const head =
    level === undefined
      ? 'Merge risk:'
      : `Merge risk - ${level.charAt(0).toUpperCase()}${level.slice(1)}:`;
  const bullets = [...reasons, ...told].filter((line) => line !== '');
  return `\n${[head, ...bullets.map((line) => `• ${escaped(line)}`)].join('\n')}`;
}
