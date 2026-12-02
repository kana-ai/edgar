/**
 * Writes a vector in the text form pgvector reads.
 * @param vector The vector.
 * @returns The vector as text, such as [0.1,0.2].
 */
export function vectorText(vector: readonly number[]): string {
  return `[${vector.join(',')}]`;
}
