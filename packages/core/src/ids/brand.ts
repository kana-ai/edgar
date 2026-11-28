import { z } from 'zod';

declare const brand: unique symbol;

/** A value of type `T` that passed the check of the brand `Name`; only its schema makes one. */
export type Brand<T, Name extends string> = T & { readonly [brand]: Name };

/**
 * Builds the schema of a brand over a base schema; the check it passes is the brand's only constructor.
 * @param base The schema every value of the brand passes.
 * @param name The brand's name, for the message.
 * @returns A schema that takes what the base takes and returns the branded value.
 */
export function branded<Name extends string, Base extends z.ZodType<string | number>>(
  base: Base,
  name: Name,
): z.ZodPipe<Base, z.ZodCustom<Brand<z.output<Base>, Name>>> {
  return base.pipe(
    z.custom<Brand<z.output<Base>, Name>>((value) => base.safeParse(value).success, {
      error: `not a ${name}`,
    }),
  );
}
