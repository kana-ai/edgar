import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

const instantDigits = 16;
const idDigits = 39;
const cursorPattern = /^[0-9]{55}$/;
const idLimit = 1n << 128n;

/** A place in the run list: the creation time and id of the last run a page showed. */
export interface Position {
  readonly createdAt: Date;
  readonly id: string;
}

/**
 * Writes a place in the run list as cursor digits: the creation time in epoch milliseconds padded to 16 digits, then the id's 128 bits in decimal padded to 39 digits, 55 digits in all.
 * @param position The creation time and id of the last run shown.
 * @returns The cursor.
 */
export function encodeCursor(position: Position): string {
  const id = BigInt(`0x${position.id.replaceAll('-', '')}`);
  const instant = String(position.createdAt.getTime()).padStart(instantDigits, '0');
  return `${instant}${id.toString().padStart(idDigits, '0')}`;
}

/** A place in an ordered log: a time, an id, and a number within that id. */
export interface Sequenced extends Position {
  readonly n: number;
}

const sequenceDigits = 9;

/**
 * Writes a place in an ordered log as cursor digits: the 55 digits of its time and id, then its number padded to 9 digits, 64 digits in all.
 * @param position The time, id and number of the last entry shown.
 * @returns The cursor.
 */
export function encodeSequenced(position: Sequenced): string {
  return `${encodeCursor(position)}${String(position.n).padStart(sequenceDigits, '0')}`;
}

/**
 * Reads cursor digits back into a place in an ordered log.
 * @param cursor The cursor a page gave.
 * @returns The place, or `error_cursor_invalid` for digits no page gives.
 */
export function decodeSequenced(cursor: string): Result<Sequenced, Problem> {
  const split = cursor.length - sequenceDigits;
  const position = decodeCursor(cursor.slice(0, split));
  if (!position.ok) return err(problem(errors, 'error_cursor_invalid', { cursor }));
  return ok({ ...position.value, n: Number(cursor.slice(split)) });
}

/**
 * Reads cursor digits back into a place in the run list.
 * @param cursor The cursor a page gave.
 * @returns The place, or `error_cursor_invalid` for digits no page gives.
 */
export function decodeCursor(cursor: string): Result<Position, Problem> {
  const invalid = err(problem(errors, 'error_cursor_invalid', { cursor }));
  if (!cursorPattern.test(cursor)) return invalid;
  const createdAt = new Date(Number(cursor.slice(0, instantDigits)));
  const id = BigInt(cursor.slice(instantDigits));
  if (Number.isNaN(createdAt.getTime()) || id >= idLimit) return invalid;
  const hex = id.toString(16).padStart(32, '0');
  const parts = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ];
  return ok({ createdAt, id: parts.join('-') });
}

/** One page of a list held in memory, the size of the whole list, and the cursor of the page after it, null on the last page. */
export interface Paged<Row> {
  readonly rows: readonly Row[];
  readonly count: number;
  readonly nextCursor: string | null;
}

/** Where a page starts and how long it is: the cursor the page before gave, and the page size. */
export interface PageQuery {
  readonly cursor?: string | undefined;
  readonly limit: number;
}

/**
 * Pages a list held in memory by a key that rises along it: the rows whose key comes after the key the cursor holds, at most limit of them. The cursor is the last key shown, so a row added or removed between two pages moves no other row.
 * @param rows The whole list, in rising key order.
 * @param keyOf The key of a row, unique in the list.
 * @param query The cursor and the page size.
 * @returns The page.
 */
export function pageInMemory<Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
  query: PageQuery,
): Paged<Row> {
  const { cursor } = query;
  const found = cursor === undefined ? 0 : rows.findIndex((row) => keyOf(row) > cursor);
  const start = found === -1 ? rows.length : found;
  const page = rows.slice(start, start + query.limit);
  const last = page.at(-1);
  const more = start + query.limit < rows.length && last !== undefined;
  return { rows: page, count: rows.length, nextCursor: more ? keyOf(last) : null };
}

/**
 * Keys a row of a list whose order is fixed by its position, such as the mounts or the doctor's checks, as its position padded so the keys rise as text.
 * @param index The position.
 * @returns The key.
 */
export function positionKey(index: number): string {
  return String(index).padStart(6, '0');
}
