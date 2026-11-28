import { z } from 'zod';

const hidden = '[secret]';

/** A secret value, such as a token; every way of printing it gives `[secret]`, and only `reveal` returns it. */
export class Secret {
  readonly #value: string;

  /**
   * Wraps a secret value.
   * @param value The value to keep out of every output.
   */
  constructor(value: string) {
    this.#value = value;
  }

  /**
   * Returns the value, for the one call that sends it.
   * @returns The value.
   */
  reveal(): string {
    return this.#value;
  }

  /**
   * Prints the secret in a string.
   * @returns `[secret]`.
   */
  toString(): string {
    return hidden;
  }

  /**
   * Prints the secret in JSON.
   * @returns `[secret]`.
   */
  toJSON(): string {
    return hidden;
  }

  /**
   * Prints the secret in an inspected value, such as a console line.
   * @returns `[secret]`.
   */
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return hidden;
  }
}

/** Parses a non-empty environment value into a `Secret`, for an extension's environment schema. */
export const secret = z
  .string()
  .min(1)
  .max(16_384)
  .transform((value) => new Secret(value));
