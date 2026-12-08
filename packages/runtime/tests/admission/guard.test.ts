import { afterAll, describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askGuard, guardReachable } from '../../src/admission/client';
import { callsOf, judge, type Asker, type GuardOptions } from '../../src/admission/guard';
import { startGuard } from '../../src/admission/server';
import { decide, type PermissionPolicy } from '../../src/admission/policy';
import type { ToolDecided } from '../../src/port/types';

const policy: PermissionPolicy = {
  version: 1,
  rules: [
    { effect: 'allow', tool: 'fs.read' },
    { effect: 'allow', tool: 'shell', args: ['git'] },
    { effect: 'ask', tool: 'shell', args: ['git', 'push'] },
    { effect: 'deny', tool: 'shell', args: ['git', 'reset'], reason: 'history stays as it is' },
  ],
};

/** A policy that allows every shell command but one. */
const open: PermissionPolicy = {
  version: 1,
  rules: [
    { effect: 'allow', tool: 'shell' },
    { effect: 'deny', tool: 'shell', args: ['git', 'reset'], reason: 'history stays' },
  ],
};

const recorded: ToolDecided[] = [];
const reasons = new Map<string, string>();
const disposers: AsyncDisposable[] = [];

afterAll(async () => {
  for (const disposer of disposers) await disposer[Symbol.asyncDispose]();
});

/**
 * Makes a short socket path, as unix socket paths are limited to about 100 bytes.
 * @returns A fresh path in the temporary folder.
 */
function socketPath(): string {
  return join(tmpdir(), `eg-${crypto.randomUUID().slice(0, 8)}.sock`);
}

/**
 * Starts a guard for one test.
 * @param ask The asker for ask calls.
 * @param askTimeoutMilliseconds How long the asker may take.
 * @returns The guard's options.
 */
function guardWith(ask: Asker, askTimeoutMilliseconds = 1_000): GuardOptions {
  const options: GuardOptions = {
    socket: socketPath(),
    policy,
    ask,
    record: (event, reason) => {
      recorded.push(event);
      reasons.set(event.callId, reason);
    },
    askTimeoutMilliseconds,
  };
  const started = startGuard(options);
  expect(started.ok).toBe(true);
  disposers.push(...(started.ok ? [started.value] : []));
  return options;
}

const person: Asker = () => Promise.resolve({ decision: 'allow', clearedBy: 'person' });
const silent: Asker = (_request, signal) =>
  new Promise((resolve) => {
    signal.addEventListener('abort', () => {
      resolve({ decision: 'allow', clearedBy: 'reviewer' });
    });
  });

describe('the guard', () => {
  test.each([
    [
      'allow',
      { callId: 'c-allow', tool: 'shell', input: { command: 'git status' } },
      { decision: 'allow', clearedBy: 'policy' },
    ],
    [
      'ask',
      { callId: 'c-ask', tool: 'shell', input: { command: 'git push' } },
      { decision: 'allow', clearedBy: 'person' },
    ],
    [
      'deny',
      { callId: 'c-deny', tool: 'shell', input: { command: 'git status; rm -rf /' } },
      { decision: 'deny', clearedBy: 'policy' },
    ],
    [
      'unknown tool',
      { callId: 'c-web', tool: 'web.fetch', input: {} },
      { decision: 'deny', clearedBy: 'policy' },
    ],
    [
      'unreadable shell',
      { callId: 'c-lex', tool: 'shell', input: { command: "git 'open" } },
      { decision: 'deny', clearedBy: 'policy' },
    ],
    [
      'shell without text',
      { callId: 'c-text', tool: 'shell', input: { command: 7 } },
      { decision: 'deny', clearedBy: 'policy' },
    ],
  ] as const)('round-trips %s over the socket and records it', async (_name, request, expected) => {
    const options = guardWith(person);
    const answer = await askGuard(options.socket, request, 2_000);
    expect(answer).toMatchObject(expected);
    expect(recorded).toContainEqual({ type: 'tool.decided', callId: request.callId, ...expected });
  });

  test('denies an ask nobody answers in time, and records it', async () => {
    const options = guardWith(silent, 20);
    const answer = await askGuard(
      options.socket,
      { callId: 'c-late', tool: 'shell', input: { command: 'git push' } },
      2_000,
    );
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'policy' });
    expect(recorded).toContainEqual({
      type: 'tool.decided',
      callId: 'c-late',
      decision: 'deny',
      clearedBy: 'policy',
    });
  });

  test('denies an ask whose asker fails', async () => {
    const options = guardWith(() => Promise.reject(new Error('reviewer down')));
    expect(
      await judge(options, { callId: 'c-fail', tool: 'shell', input: { command: 'git push' } }),
    ).toMatchObject({
      decision: 'deny',
    });
  });

  test('denies a malformed request line', async () => {
    const options = guardWith(person);
    const reply = Promise.withResolvers<string>();
    const socket = await Bun.connect({
      unix: options.socket,
      socket: {
        open: (open) => {
          open.write('{"callId": 1}\n');
        },
        data: (_open, chunk) => {
          reply.resolve(chunk.toString());
        },
      },
    });
    expect(JSON.parse(await reply.promise)).toMatchObject({
      decision: 'deny',
      clearedBy: 'policy',
    });
    socket.end();
  });

  test('the client denies when the socket is missing, closed or silent', async () => {
    const closing = Bun.listen({
      unix: socketPath(),
      socket: {
        open: (socket) => {
          socket.end();
        },
        data: () => undefined,
      },
    });
    const quiet = Bun.listen({ unix: socketPath(), socket: { data: () => undefined } });
    const request = { callId: 'c-x', tool: 'fs.read', input: {} };
    const answers = await Promise.all([
      askGuard(socketPath(), request, 500),
      askGuard(closing.unix, request, 500),
      askGuard(quiet.unix, request, 30),
    ]);
    closing.stop(true);
    quiet.stop(true);
    expect(answers.map((answer) => answer.decision)).toEqual(['deny', 'deny', 'deny']);
  });

  test('tells whether a guard listens', async () => {
    const options = guardWith(person);
    expect([await guardReachable(options.socket), await guardReachable(socketPath())]).toEqual([
      true,
      false,
    ]);
  });

  test('asks once for a call id asked twice, and denies the id with another input', async () => {
    let asked = 0;
    const options = guardWith(() => {
      asked += 1;
      return Promise.resolve({ decision: 'allow', clearedBy: 'person' });
    });
    const request = { callId: 'c-twice', tool: 'shell', input: { command: 'git push' } };
    const answers = [
      await askGuard(options.socket, request, 1_000),
      await askGuard(options.socket, request, 1_000),
      await askGuard(options.socket, { ...request, input: { command: 'git push --force' } }, 1_000),
    ];
    expect(answers.map((answer) => answer.decision)).toEqual(['allow', 'allow', 'deny']);
    expect([asked, recorded.filter((event) => event.callId === 'c-twice').length]).toEqual([1, 1]);
  });

  test.each([
    [
      'make 2>&1 | tee log',
      [
        { tool: 'shell', args: ['make'] },
        { tool: 'shell', args: ['tee', 'log'] },
      ],
    ],
    ['ls 2>/dev/null', [{ tool: 'shell', args: ['ls'] }]],
    ['sort > /tmp/out.txt 2>> /tmp/run/err.log', [{ tool: 'shell', args: ['sort'] }]],
    [
      'echo x > /tmp/../etc/x',
      [
        { tool: 'shell', args: ['echo', 'x'] },
        { tool: 'fs.edit', args: ['/tmp/../etc/x'] },
      ],
    ],
    [
      'echo x > /tmp/$TARGET',
      [
        { tool: 'shell', args: ['echo', 'x'] },
        { tool: 'fs.edit', args: ['/tmp/$TARGET'] },
      ],
    ],
    ["cat > /tmp/input.txt <<'EOF'\nrm -rf /\nEOF", [{ tool: 'shell', args: ['cat'] }]],
    [
      'cat > out.txt <<EOF\nplain\nEOF',
      [
        { tool: 'shell', args: ['cat'] },
        { tool: 'fs.edit', args: ['out.txt'] },
      ],
    ],
    ['A=1 B=two git push', [{ tool: 'shell', args: ['git', 'push'] }]],
    ['A=1', [{ tool: 'shell', args: [] }]],
    [
      'timeout 20 curl https://example.com',
      [{ tool: 'shell', args: ['curl', 'https://example.com'] }],
    ],
    [
      '/usr/bin/timeout -s KILL --foreground 200 npm install',
      [{ tool: 'shell', args: ['npm', 'install'] }],
    ],
    [
      'env -i A=1 nice -n 5 nohup git reset --hard',
      [{ tool: 'shell', args: ['git', 'reset', '--hard'] }],
    ],
    ['stdbuf -oL time -p command exec -a x git push', [{ tool: 'shell', args: ['git', 'push'] }]],
    ['timeout 20', [{ tool: 'shell', args: ['timeout', '20'] }]],
    [
      'git log > /etc/passwd',
      [
        { tool: 'shell', args: ['git', 'log'] },
        { tool: 'fs.edit', args: ['/etc/passwd'] },
      ],
    ],
    [
      'wc < secret.txt',
      [
        { tool: 'shell', args: ['wc'] },
        { tool: 'fs.read', args: ['secret.txt'] },
      ],
    ],
  ])('reads the calls of %p, a redirect target as a file access', (command, calls) => {
    expect(callsOf({ callId: 'c', tool: 'shell', input: { command } })).toEqual({
      ok: true,
      value: calls,
    });
  });

  test.each([
    [
      'fs.edit',
      { file_path: '/work/slot/certs/key.pem', old_string: 'a', new_string: 'b' },
      ['/work/slot/certs/key.pem'],
    ],
    ['fs.edit', { notebook_path: 'notes.ipynb', new_source: 'x' }, ['notes.ipynb']],
    ['fs.edit', { path: 'src/a.ts', before: 'a', after: 'b' }, ['src/a.ts']],
    ['fs.read', { path: 7 }, []],
    ['memory.recall', { query: 'x' }, []],
  ] as const)('reads the file a %s call names as its word', (tool, input, args) => {
    expect(callsOf({ callId: 'c', tool, input })).toEqual({ ok: true, value: [{ tool, args }] });
  });

  test('tells the agent and the record which deny rule refused a call, and why', async () => {
    const options = guardWith(person);
    const answer = await askGuard(
      options.socket,
      { callId: 'c-rule', tool: 'shell', input: { command: 'git status && git reset --hard' } },
      1_000,
    );
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'policy' });
    expect(answer.reason).toContain('git reset');
    expect(answer.reason).toContain('history stays as it is');
    expect(reasons.get('c-rule')).toBe(answer.reason);
  });

  test('a denied command inside a subshell is denied', async () => {
    const options = guardWith(person);
    const answer = await askGuard(
      options.socket,
      { callId: 'c-sub', tool: 'shell', input: { command: '(git status && git reset --hard)' } },
      1_000,
    );
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'policy' });
    expect(answer.reason).toContain('git reset');
  });

  test('names the call no rule allows', async () => {
    const options = guardWith(person);
    const answer = await judge(options, {
      callId: 'c-none',
      tool: 'shell',
      input: { command: 'git status; npm publish' },
    });
    expect(answer.decision).toBe('deny');
    expect(answer.reason).toContain('shell npm');
  });

  test("carries the asker's reason, or who answered when it gives none", async () => {
    const said = guardWith(() =>
      Promise.resolve({ decision: 'deny', clearedBy: 'reviewer', reason: 'it reaches a remote' }),
    );
    const silentReason = guardWith(person);
    const request = { callId: 'c-why', tool: 'shell', input: { command: 'git push' } };
    expect(await judge(said, request)).toEqual({
      decision: 'deny',
      clearedBy: 'reviewer',
      reason: 'it reaches a remote',
    });
    expect((await judge(silentReason, { ...request, callId: 'c-who' })).reason).toContain('person');
    expect(reasons.get('c-why')).toBe('it reaches a remote');
  });

  test('cuts a long reason to what the answer holds', async () => {
    const options = guardWith(() =>
      Promise.resolve({ decision: 'deny', clearedBy: 'reviewer', reason: 'x'.repeat(900) }),
    );
    const answer = await askGuard(
      options.socket,
      { callId: 'c-long', tool: 'shell', input: { command: 'git push' } },
      1_000,
    );
    expect([answer.decision, answer.reason.length]).toEqual(['deny', 500]);
  });

  test.each([
    'timeout 20 git reset --hard',
    'env A=1 nice -n 5 git reset --hard',
    'env - git reset --hard',
    '/usr/bin/git reset --hard',
    './bin/git reset --hard',
    "sh -c 'git reset --hard'",
    "bash -lc 'cd pkg && git reset --hard'",
    "eval 'git reset' --hard",
    'xargs -n 1 -P 4 git reset --hard',
    "find . -name '*.lock' -exec git reset --hard {} ';'",
    'find . -execdir git reset --hard {} +',
    'setsid ionice -c 3 taskset 0x1 chrt -o 0 git reset --hard',
    'flock /tmp/lock git reset --hard',
    "flock -w 5 /tmp/lock -c 'git reset --hard'",
    "watch -n 5 'git reset --hard'",
    'busybox git reset --hard',
    'sh -c "bash -c \'timeout 5 git reset --hard\'"',
    "bash -c -- 'git reset --hard'",
    "sh -e -c -x 'git reset --hard'",
    "builtin eval 'git reset --hard'",
    'builtin command git reset --hard',
  ])(
    'denies %p as the command it really runs, under a policy that allows every other command',
    (command) => {
      const called = callsOf({ callId: 'c-wrap', tool: 'shell', input: { command } });
      expect(called.ok ? called.value.map((call) => decide(open, call)) : ['refused']).toContain(
        'deny',
      );
    },
  );

  test.each([
    "env -iS 'git reset --hard'",
    "env -vS 'git reset --hard'",
    '/usr/bin/env -0S x',
    'sh',
    "echo 'git reset --hard' | sh",
    'sh -s',
    'bash -s arg < script.txt',
    'bash -o pipefail',
    'find . -exec git reset --hard',
  ])('refuses %p, whose command it cannot read', (command) => {
    const called = callsOf({ callId: 'c', tool: 'shell', input: { command } });
    expect(called.ok ? undefined : called.error.code).toBe('error_shell_unparseable');
  });

  test('reads a shell line nested past the limit as unreadable, so it is denied', () => {
    const command = Array.from({ length: 10 }, () => 'timeout 1').join(' ') + ' git status';
    const called = callsOf({ callId: 'c', tool: 'shell', input: { command } });
    expect(called.ok ? undefined : called.error.code).toBe('error_shell_unparseable');
  });

  test.each([
    'command -v npm',
    'command -V git',
    'git status',
    'bash script.sh',
    'bash --version',
    'env',
  ])('allows %p, which runs no denied command', (command) => {
    const called = callsOf({ callId: 'c', tool: 'shell', input: { command } });
    expect(called.ok ? called.value.map((call) => decide(open, call)) : ['refused']).not.toContain(
      'deny',
    );
  });

  test('still allows only the exact command an allow rule names, never a file of that name by its path', () => {
    const allowGit: PermissionPolicy = {
      version: 1,
      rules: [{ effect: 'allow', tool: 'shell', args: ['git'] }],
    };
    const called = callsOf({ callId: 'c', tool: 'shell', input: { command: './git status' } });
    expect(called.ok ? called.value.map((call) => decide(allowGit, call)) : []).toEqual(['deny']);
  });

  test('refuses a wrapper whose command it cannot read, such as env -S', () => {
    const called = callsOf({
      callId: 'c',
      tool: 'shell',
      input: { command: "env -S 'git reset --hard'" },
    });
    expect(called.ok ? undefined : called.error.code).toBe('error_shell_unparseable');
  });

  test('denies a write through a redirect the policy does not allow', async () => {
    const options = guardWith(person);
    expect(
      await askGuard(
        options.socket,
        { callId: 'c-redirect', tool: 'shell', input: { command: 'git status > notes.txt' } },
        1_000,
      ),
    ).toMatchObject({ decision: 'deny' });
  });
});

describe('the checks a project declares', () => {
  const check = 'bun install --frozen-lockfile && bun test';
  const shellPolicy: PermissionPolicy = {
    version: 1,
    rules: [
      { effect: 'allow', tool: 'shell' },
      { effect: 'ask', tool: 'shell' },
      { effect: 'deny', tool: 'shell', args: ['bun', 'install'], reason: 'no installs' },
    ],
  };

  /**
   * Builds guard options over the shell policy that keep what reached the judge.
   * @param asked Where each command sent to the judge goes.
   * @param rules The policy's rules, the shell policy's by default.
   * @returns The options.
   */
  function declaring(asked: string[], rules = shellPolicy.rules): GuardOptions {
    return {
      socket: socketPath(),
      policy: { version: 1, rules },
      ask: (request) => {
        asked.push(String(request.input['command']));
        return Promise.resolve({ decision: 'deny', clearedBy: 'reviewer', reason: 'judged' });
      },
      record: () => undefined,
      askTimeoutMilliseconds: 1_000,
      checks: {
        folder: '/srv/slots/run-1',
        commands: [{ run: check }, { run: 'npm ci && npm test', cwd: 'web' }],
      },
    };
  }

  test.each([check, `cd /srv/slots/run-1 && ${check}`])(
    'allows the declared check %p without asking the judge',
    async (command) => {
      const asked: string[] = [];
      const answer = await judge(declaring(asked), {
        callId: 'c-1',
        tool: 'shell',
        input: { command },
      });
      expect(answer).toMatchObject({ decision: 'allow', clearedBy: 'policy' });
      expect(asked).toEqual([]);
    },
  );

  test.each([
    'npm ci && npm test',
    'cd web && npm ci && npm test',
    "cd 'web' && npm ci && npm test",
    'cd /srv/slots/run-1/web && npm ci && npm test',
  ])(
    'allows %p, the check that runs in its own folder, without asking the judge',
    async (command) => {
      const asked: string[] = [];
      const answer = await judge(declaring(asked), {
        callId: 'c-1',
        tool: 'shell',
        input: { command },
      });
      expect(answer).toMatchObject({ decision: 'allow', clearedBy: 'policy' });
      expect(asked).toEqual([]);
    },
  );

  test.each(['cd api && npm ci && npm test', 'cd /srv/slots/run-1/api && npm ci && npm test'])(
    'sends %p to the judge, as it runs the check from another folder',
    async (command) => {
      const asked: string[] = [];
      const answer = await judge(declaring(asked), {
        callId: 'c-1',
        tool: 'shell',
        input: { command },
      });
      expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'reviewer' });
      expect(asked).toEqual([command]);
    },
  );

  test('still sends any other command to the judge', async () => {
    const asked: string[] = [];
    const answer = await judge(declaring(asked), {
      callId: 'c-1',
      tool: 'shell',
      input: { command: 'bun test --watch' },
    });
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'reviewer' });
    expect(asked).toEqual(['bun test --watch']);
  });

  test.each([
    `cd /srv/slots/run-2 && ${check}`,
    `${check} && bun install left-pad`,
    `cd /srv/slots/run-1; ${check}`,
  ])('decides %p by the policy, as it is not the declared check', async (command) => {
    const asked: string[] = [];
    const answer = await judge(declaring(asked), {
      callId: 'c-1',
      tool: 'shell',
      input: { command },
    });
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'policy' });
  });

  test('gives no shell to a session whose policy allows none', async () => {
    const asked: string[] = [];
    const answer = await judge(declaring(asked, [{ effect: 'allow', tool: 'fs.read' }]), {
      callId: 'c-1',
      tool: 'shell',
      input: { command: check },
    });
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'policy' });
  });
});
