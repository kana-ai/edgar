import type { Insertable, Selectable } from 'kysely';
import type { DB as Generated } from '../generated/database';
import type { Tables } from './index';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type NullMatches<H, G> = (null extends H ? true : false) extends (null extends G ? true : false)
  ? true
  : false;
type Column<H, G> = [H] extends [G] ? NullMatches<H, G> : false;
type All<U> = false extends U ? false : true;
type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];
type Shape<H, G> =
  Equal<keyof H, keyof G> extends true
    ? Equal<OptionalKeys<H>, OptionalKeys<G>> extends true
      ? All<{ [K in keyof H & keyof G]: Column<H[K], G[K]> }[keyof H & keyof G]>
      : false
    : false;
type TableDrift<H, G> = All<
  Shape<Selectable<H>, Selectable<G>> | Shape<Insertable<H>, Insertable<G>>
>;
type Drift =
  Equal<keyof Tables, keyof Generated> extends true
    ? All<
        {
          [T in keyof Tables & keyof Generated]: TableDrift<Tables[T], Generated[T]>;
        }[keyof Tables & keyof Generated]
      >
    : false;

/** Compiles only while every hand-written table matches the generated one, read and written: a column may narrow, never widen, hide null, or change whether an insert may leave it out. */
export const tablesMatchMigrations: Drift = true;
