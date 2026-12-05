import { afterAll, describe, expect, test } from 'bun:test';
import { startGuard } from '@edgar/runtime';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardHook, guardPermission } from '../../src/adapter/guard';

const socket = join(tmpdir(), `sd-${crypto.randomUUID().slice(0, 8)}.sock`);
const asked: string[] = [];
const guard = startGuard({
  socket,
  policy: {
    version: 1,
    rules: [
      { effect: 'allow', tool: 'fs.read' },
      { effect: 'allow', tool: 'fs.edit' },
    ],
  },
  ask: () => Promise.resolve({ decision: 'deny', clearedBy: 'reviewer' }),
  record: (event) => {
    asked.push(`${event.callId} ${event.decision}`);
  },
  askTimeoutMilliseconds: 100,
});
afterAll(async () => {
  await (guard.ok ? guard.value[Symbol.asyncDispose]() : Promise.resolve());
});
const checkout = tmpdir();
const target = { socket, shellTool: 'shell', timeoutMilliseconds: 1_000, checkout };
const signal = AbortSignal.timeout(2_000);
const base = { session_id: 's', transcript_path: '/t', cwd: '/slot' };

describe('the SDK guard callbacks', () => {
  test('the permission callback allows what the policy allows and denies the rest', async () => {
    const permission = guardPermission(target);
    expect(
      await permission(
        'Read',
        { file_path: 'a' },
        { signal, requestId: 'r', toolUseID: 'toolu_1' },
      ),
    ).toEqual({ behavior: 'allow', updatedInput: { file_path: 'a' } });
    expect(
      await permission(
        'Bash',
        { command: 'rm -rf /' },
        { signal, requestId: 'r', toolUseID: 'toolu_2' },
      ),
    ).toMatchObject({ behavior: 'deny' });
    expect(
      asked
        .filter((entry) => entry.startsWith('toolu_1') || entry.startsWith('toolu_2'))
        .toSorted(),
    ).toEqual(['toolu_1 allow', 'toolu_2 deny']);
  });

  test.each([
    [checkout, '.claude/skills/review/SKILL.md', 'allow'],
    [checkout, '.yarn/patches/tool-npm-1.0.0.patch', 'allow'],
    [checkout, 'README.md', 'allow'],
    [checkout, '.git/hooks/pre-commit', 'deny'],
    [checkout, '.claude/settings.json', 'deny'],
    [checkout, '../outside-the-checkout.txt', 'deny'],
    [null, '.claude/skills/review/SKILL.md', 'deny'],
  ])(
    'the permission callback, in %s, answers an edit of %s: %s',
    async (folder, path, behavior) => {
      const permission = guardPermission({ ...target, checkout: folder });
      expect(
        await permission(
          'Edit',
          { file_path: join(checkout, path) },
          { signal, requestId: 'r', toolUseID: crypto.randomUUID() },
        ),
      ).toMatchObject({ behavior });
    },
  );

  test('an edit in the checkout the guard denies stays denied', async () => {
    const permission = guardPermission({ ...target, socket: join(tmpdir(), 'missing.sock') });
    expect(
      await permission(
        'Edit',
        { file_path: join(checkout, '.claude/note.md') },
        { signal, requestId: 'r', toolUseID: 'toolu_5' },
      ),
    ).toMatchObject({ behavior: 'deny' });
  });

  test('the PreToolUse hook answers with the guard decision', async () => {
    const hook = guardHook(target);
    const input = {
      ...base,
      hook_event_name: 'PreToolUse' as const,
      tool_name: 'Bash',
      tool_input: { command: 'true' },
      tool_use_id: 'toolu_3',
    };
    expect(await hook(input, 'toolu_3', { signal })).toMatchObject({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
    });
  });

  test('a missing guard denies', async () => {
    const permission = guardPermission({ ...target, socket: join(tmpdir(), 'missing.sock') });
    expect(
      await permission('Read', {}, { signal, requestId: 'r', toolUseID: 'toolu_4' }),
    ).toMatchObject({ behavior: 'deny' });
  });
});
