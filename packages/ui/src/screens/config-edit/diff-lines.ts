import type { DiffLine } from '#ui/data-display/index';

export type FileDiff = {
  readonly lines: readonly DiffLine[];
  readonly added: number;
  readonly removed: number;
};

type Op = { readonly kind: DiffLine['kind']; readonly text: string };

/** The longest common subsequence walk: equal lines kept, removals before additions in a block. */
const opsOf = (a: readonly string[], b: readonly string[]): Op[] => {
  const width = b.length + 1;
  const table = Array.from({ length: (a.length + 1) * width }, () => 0);
  const at = (i: number, j: number): number => table[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const left = a[i];
    const right = b[j];
    if (left !== undefined && right !== undefined && left === right) {
      ops.push({ kind: 'context', text: left });
      i += 1;
      j += 1;
    } else if (left !== undefined && (right === undefined || at(i + 1, j) >= at(i, j + 1))) {
      ops.push({ kind: 'remove', text: left });
      i += 1;
    } else if (right !== undefined) {
      ops.push({ kind: 'add', text: right });
      j += 1;
    }
  }
  return ops;
};

/**
 * The changed lines of a file with `context` unchanged lines before each block.
 * Every line carries the new file's line number; a removed line takes the number its
 * replacement starts at, as the boards draw it.
 */
export const diffLines = (before: string, after: string, context = 1): FileDiff => {
  const lines: DiffLine[] = [];
  let lead: DiffLine[] = [];
  let next = 1;
  let added = 0;
  let removed = 0;
  for (const op of opsOf(before.split('\n'), after.split('\n'))) {
    if (op.kind === 'context') {
      const line: DiffLine = { kind: 'context', number: next, text: op.text };
      lead = context > 0 ? [...lead, line].slice(-context) : [];
      next += 1;
      continue;
    }
    lines.push(...lead);
    lead = [];
    if (op.kind === 'remove') {
      lines.push({ kind: 'remove', number: next, text: op.text });
      removed += 1;
    } else {
      lines.push({ kind: 'add', number: next, text: op.text });
      next += 1;
      added += 1;
    }
  }
  return { lines, added, removed };
};
