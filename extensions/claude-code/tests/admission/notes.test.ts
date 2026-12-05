import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editsCheckout, permissionOutput, refusedEdit } from '../../src/admission/notes';

let root = '';
let checkout = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'notes-'));
  checkout = join(root, 'checkout');
  await mkdir(join(checkout, '.claude/skills/review'), { recursive: true });
  await mkdir(join(checkout, '.agents/skills/shared'), { recursive: true });
  await mkdir(join(root, 'outside'));
  await mkdir(join(checkout, '.git/hooks'), { recursive: true });
  await symlink('../.git/hooks', join(checkout, '.claude/skills/hooks'));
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
 * @returns Whether a session may change it.
 */
function edits(path: string): boolean {
  return editsCheckout(checkout, 'Edit', { file_path: join(checkout, path) });
}

describe('editsCheckout', () => {
  test.each([
    '.claude/skills/review/SKILL.md',
    '.claude/skills/shared/SKILL.md',
    '.yarn/patches/tool-npm-1.0.0.patch',
    '.vscode/settings.json',
    'README.md',
    'packages/api/new/file.ts',
  ])('lets a session change %s inside its checkout', (path) => {
    expect(edits(path)).toBeTrue();
  });

  test.each([
    '.git/config',
    '.git/hooks/pre-commit',
    '.claude/../.git/hooks/note.md',
    '.claude/skills/hooks/pre-commit',
    '.claude/skills/outside/note.md',
    '.claude/skills/dangling.md',
    '.claude/skills/settings.md',
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.claude/hooks/check.sh',
    '.claude/skills/review/run.py',
    'packages/api/.claude/settings.json',
    '../outside/note.md',
  ])('refuses %s: outside the checkout, in .git, or not a note under .claude', (path) => {
    expect(edits(path)).toBeFalse();
  });

  test.each([
    ['Edit', { file_path: 'README.md' }],
    ['MultiEdit', { file_path: 'README.md' }],
    ['Write', { file_path: 'README.md' }],
    ['NotebookEdit', { notebook_path: 'notes/run.ipynb' }],
  ])('reads the file of %s', (tool, input) => {
    expect(editsCheckout(checkout, tool, input)).toBeTrue();
  });

  test.each([
    ['Bash', { command: 'true', file_path: 'README.md' }],
    ['Edit', {}],
    ['Edit', { file_path: 4 }],
  ])('takes no other call as an edit: %s %p', (tool, input) => {
    expect(editsCheckout(checkout, tool, input)).toBeFalse();
  });

  test('takes nothing without a checkout', () => {
    const missing = join(root, 'missing');
    expect(editsCheckout(missing, 'Edit', { file_path: join(missing, 'README.md') })).toBeFalse();
  });
});

describe('permissionOutput', () => {
  const request = { hook_event_name: 'PermissionRequest', tool_name: 'Edit', tool_input: {} };

  test.each([
    ['.yarn/patches/tool-npm-1.0.0.patch', { behavior: 'allow' }],
    ['.git/config', { behavior: 'deny', message: refusedEdit }],
  ])('answers for an edit of %s', (path, decision) => {
    const tool_input = { file_path: join(checkout, path) };
    const text = permissionOutput(JSON.stringify({ ...request, tool_input }), checkout);
    expect(JSON.parse(text ?? '')).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision },
    });
  });

  test('allows a shell command Claude Code wants approved, which the guard allowed', () => {
    const tool_input = { command: 'cp new.patch .yarn/patches/tool.patch && yarn install' };
    const text = permissionOutput(
      JSON.stringify({ ...request, tool_name: 'Bash', tool_input }),
      checkout,
    );
    expect(JSON.parse(text ?? '')).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
  });

  test.each(['not json', '{}', JSON.stringify({ ...request, hook_event_name: 'PreToolUse' })])(
    'reads no request from %s',
    (text) => {
      expect(permissionOutput(text, checkout)).toBeUndefined();
    },
  );
});
