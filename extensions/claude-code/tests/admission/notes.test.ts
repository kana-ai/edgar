import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editsNote, notNote, permissionOutput } from '../../src/admission/notes';

let root = '';
let checkout = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'notes-'));
  checkout = join(root, 'checkout');
  await mkdir(join(checkout, '.claude/skills/review'), { recursive: true });
  await mkdir(join(checkout, '.agents/skills/shared'), { recursive: true });
  await mkdir(join(root, 'outside'));
  await writeFile(join(checkout, '.claude/skills/review/SKILL.md'), 'one');
  await writeFile(join(checkout, '.claude/settings.json'), '{}');
  await writeFile(join(checkout, '.agents/skills/shared/SKILL.md'), 'one');
  await symlink('../../.agents/skills/shared', join(checkout, '.claude/skills/shared'));
  await symlink('../settings.json', join(checkout, '.claude/skills/settings.md'));
  await symlink('../settings.local.json', join(checkout, '.claude/skills/dangling.md'));
  await symlink(join(root, 'outside'), join(checkout, '.claude/skills/outside'));
});

afterAll(() => rm(root, { recursive: true }));

/**
 * Asks about one Edit.
 * @param path The path, relative to the checkout.
 * @returns Whether it edits a note.
 */
function edits(path: string): boolean {
  return editsNote(checkout, 'Edit', { file_path: join(checkout, path) });
}

describe('editsNote', () => {
  test.each([
    '.claude/skills/review/SKILL.md',
    '.claude/skills/fresh/reference/new.md',
    '.claude/CLAUDE.md',
    'packages/api/.claude/rules/style.md',
    '.claude/skills/shared/SKILL.md',
  ])('takes the note %s', (path) => {
    expect(edits(path)).toBeTrue();
  });

  test.each([
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.claude/hooks/check.sh',
    '.claude/skills/review/run.py',
    '.claude/skills/settings.md',
    '.claude/skills/dangling.md',
    '.claude/skills/outside/note.md',
    '.claude/../.git/hooks/note.md',
    '.git/.claude/note.md',
    '.vscode/note.md',
    'README.md',
    '../outside/.claude/note.md',
  ])('leaves %s refused', (path) => {
    expect(edits(path)).toBeFalse();
  });

  test.each(['Edit', 'MultiEdit', 'Write'])('reads the file of %s', (tool) => {
    const file_path = '.claude/skills/review/SKILL.md';
    expect(editsNote(checkout, tool, { file_path })).toBeTrue();
  });

  test.each([
    ['Bash', { command: 'true', file_path: '.claude/note.md' }],
    ['NotebookEdit', { notebook_path: '.claude/note.md' }],
    ['Edit', {}],
    ['Edit', { file_path: 4 }],
  ])('takes no other call: %s %p', (tool, input) => {
    expect(editsNote(checkout, tool, input)).toBeFalse();
  });

  test('takes nothing without a checkout', () => {
    const missing = join(root, 'missing');
    expect(editsNote(missing, 'Edit', { file_path: join(missing, '.claude/note.md') })).toBeFalse();
  });
});

describe('permissionOutput', () => {
  const request = { hook_event_name: 'PermissionRequest', tool_name: 'Edit', tool_input: {} };

  test.each([
    ['.claude/skills/review/SKILL.md', { behavior: 'allow' }],
    ['.claude/settings.json', { behavior: 'deny', message: notNote }],
  ])('answers for %s', (path, decision) => {
    const tool_input = { file_path: join(checkout, path) };
    const text = permissionOutput(JSON.stringify({ ...request, tool_input }), checkout);
    expect(JSON.parse(text ?? '')).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision },
    });
  });

  test.each(['not json', '{}', JSON.stringify({ ...request, hook_event_name: 'PreToolUse' })])(
    'reads no request from %s',
    (text) => {
      expect(permissionOutput(text, checkout)).toBeUndefined();
    },
  );
});
