import { readdirSync, readFileSync } from 'node:fs';

/** Where the program is. */
const folder = new URL('../program/', import.meta.url);

/**
 * Reads the program's files, as they are written: this runs while EDGAR is built or loaded, so a compiled EDGAR carries them.
 * @returns The files, each with its name and its text.
 */
export function programFiles(): { name: string; contents: string }[] {
  return readdirSync(folder)
    .toSorted()
    .map((name) => ({ name, contents: readFileSync(new URL(name, folder), 'utf8') }));
}
