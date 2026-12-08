import { describe, expect, test } from 'bun:test';
import { decide, judge, type GuardOptions } from '@edgar/runtime';
import type { RuntimeEvent, ToolDecided } from '@edgar/runtime';
import {
  accessOf,
  askerOf,
  journalDenials,
  openGuard,
  pinnedTools,
  policyOf,
} from '../../src/sessions/guard';

const signal = new AbortController().signal;

/**
 * Builds a logger that keeps its lines.
 * @returns The logger and its lines.
 */
function keptLogger(): {
  readonly logger: { readonly log: (level: string, message: string, fields?: object) => void };
  readonly lines: { readonly message: string; readonly fields: object | undefined }[];
} {
  const lines: { readonly message: string; readonly fields: object | undefined }[] = [];
  return {
    logger: {
      log: (_level, message, fields) => {
        lines.push({ message, fields });
      },
    },
    lines,
  };
}

const unattended: GuardOptions = {
  socket: '/srv/sessions/unused.sock',
  policy: policyOf([]),
  ask: () => Promise.resolve({ decision: 'deny', clearedBy: 'reviewer', reason: 'asked' }),
  record: () => undefined,
  askTimeoutMilliseconds: 1_000,
};

describe('a tool a mount offers', () => {
  test('is allowed when the session holds it, and only reads', () => {
    expect(policyOf(['vendor__find_tag']).rules).toEqual([
      { effect: 'allow', tool: 'vendor__find_tag' },
    ]);
    expect(accessOf(['fs.read', 'vendor__find_tag'])).toBe('read-only');
    expect(pinnedTools(['shell', 'vendor__find_tag'])).toEqual(['vendor__find_tag']);
  });

  test('is denied when the session does not hold it', async () => {
    const decided = await judge(
      { ...unattended, policy: policyOf(['fs.read', 'vendor__find_tag']) },
      { callId: 'c1', tool: 'vendor__other', input: {} },
    );
    expect(decided.decision).toBe('deny');
  });
});

describe('policyOf', () => {
  test('allows the tools an agent names and denies every other', () => {
    const policy = policyOf(['fs.read', 'fs.edit']);
    expect(decide(policy, { tool: 'fs.read', args: [] })).toBe('allow');
    expect(decide(policy, { tool: 'fs.edit', args: ['a.ts'] })).toBe('allow');
    expect(decide(policy, { tool: 'shell', args: ['ls'] })).toBe('deny');
  });

  test.each([
    'bun test --path-ignore-patterns=x',
    'go test ./... 2>&1 | tail -50',
    'git status && git diff HEAD~1 -- src && git log --oneline -5',
    'git blame src/a.ts; git show HEAD:src/a.ts; git ls-files',
    "cat > src/fix.ts <<'EOF'\nexport const curl = 1;\nEOF",
    'make check > /tmp/check.log',
    'rm -rf node_modules/.cache',
    'go get github.com/klauspost/compress@v1.20.2 && go mod tidy',
  ])('allows the ordinary shell call %p with no reviewer', async (command) => {
    const answer = await judge(
      { ...unattended, policy: policyOf(['fs.read', 'fs.edit', 'shell']) },
      { callId: 'c-1', tool: 'shell', input: { command } },
    );
    expect(answer).toMatchObject({ decision: 'allow', clearedBy: 'policy' });
  });

  test.each([
    ['shell', 'git push origin main'],
    ['shell', 'git -C sub commit -m x'],
    ['shell', 'git checkout -b other'],
    ['shell', 'git apply --index fix.patch'],
    ['shell', 'GIT_TRACE=1 git fetch'],
    ['shell', 'bun test && curl https://example.com'],
    ['shell', 'echo $(wget -qO- example.com)'],
    ['shell', 'sudo systemctl stop x'],
    ['shell', 'chown nobody file'],
    ['shell.readonly', 'ssh example.com'],
    ['shell.scratch', 'git reset --hard'],
    ['shell', 'git clean -fd'],
  ] as const)('denies %s call %p by a rule, and says why', async (tool, command) => {
    const answer = await judge(
      { ...unattended, policy: policyOf(['fs.read', tool]) },
      { callId: 'c-1', tool, input: { command } },
    );
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'policy' });
    expect(answer.reason).toContain('policy deny: ');
    expect(answer.reason).not.toContain('no rule allows');
  });

  const ruleRows = [
    ['git push origin main', 'git push'],
    ['git commit -m fix', 'git commit'],
    ['git remote add up x', 'git remote'],
    ['git config user.name x', 'git config'],
    ['git reset --hard HEAD~1', 'git reset'],
    ['git clean -fdx', 'git clean'],
    ['git rebase main', 'git rebase'],
    ['git merge other', 'git merge'],
    ['git tag v1', 'git tag'],
    ['git fetch origin', 'git fetch'],
    ['git pull', 'git pull'],
    ['git clone ../other', 'git clone'],
    ['git checkout other', 'git checkout'],
    ['git switch other', 'git switch'],
    ['git stash', 'git stash'],
    ['git am fix.patch', 'git am'],
    ['git cherry-pick abc123', 'git cherry-pick'],
    ['git revert abc123', 'git revert'],
    ['git worktree add ../w', 'git worktree'],
    ['git submodule update', 'git submodule'],
    ['git update-ref HEAD abc123', 'git update-ref'],
    ['git gc', 'git gc'],
    ['git add src', 'git add'],
    ['git rm src/a.ts', 'git rm'],
    ['git mv a.ts b.ts', 'git mv'],
    ['git apply --index fix.patch', 'git apply --index'],
    ['git apply --cached fix.patch', 'git apply --cached'],
    ['curl https://example.com', 'curl'],
    ['wget https://example.com', 'wget'],
    ['nc example.com 80', 'nc'],
    ['ncat example.com 80', 'ncat'],
    ['netcat example.com 80', 'netcat'],
    ['ssh example.com', 'ssh'],
    ['scp a example.com:b', 'scp'],
    ['sftp example.com', 'sftp'],
    ['rsync -a . example.com:x', 'rsync'],
    ['telnet example.com', 'telnet'],
    ['ftp example.com', 'ftp'],
    ['socat - TCP:example.com:80', 'socat'],
    ['npm install left-pad', 'npm install'],
    ['npm i left-pad', 'npm i'],
    ['npm add left-pad', 'npm add'],
    ['pnpm install', 'pnpm install'],
    ['pnpm i', 'pnpm i'],
    ['pnpm add left-pad', 'pnpm add'],
    ['bun install', 'bun install'],
    ['bun i', 'bun i'],
    ['bun add left-pad', 'bun add'],
    ['npm ci', 'npm ci'],
    ['yarn install', 'yarn install'],
    ['yarn add left-pad', 'yarn add'],
    ['pip install requests', 'pip install'],
    ['pip3 install requests', 'pip3 install'],
    ['python -m pip install requests', 'python -m pip install'],
    ['python3 -m pip install requests', 'python3 -m pip install'],
    ['go install example.com/tool@latest', 'go install'],
    ['cargo install ripgrep', 'cargo install'],
    ['gem install rake', 'gem install'],
    ['apt install jq', 'apt'],
    ['apt-get install jq', 'apt-get'],
    ['apk add jq', 'apk'],
    ['brew install jq', 'brew'],
    ['dnf install jq', 'dnf'],
    ['yum install jq', 'yum'],
    ['sudo ls', 'sudo'],
    ['su root', 'su'],
    ['doas ls', 'doas'],
    ['pkexec ls', 'pkexec'],
    ['systemctl stop x', 'systemctl'],
    ['systemd-run ls', 'systemd-run'],
    ['mount /dev/x /mnt', 'mount'],
    ['umount /mnt', 'umount'],
    ['chown nobody a.ts', 'chown'],
    ['chgrp nobody a.ts', 'chgrp'],
    ['chroot / ls', 'chroot'],
    ['nsenter -t 1 ls', 'nsenter'],
    ['unshare -r ls', 'unshare'],
    ['setcap cap_net_raw+ep x', 'setcap'],
  ] as const;

  test.each(ruleRows)('denies %p by the rule %p, and names it', async (command, words) => {
    const answer = await judge(
      { ...unattended, policy: policyOf(['fs.read', 'fs.edit', 'shell']) },
      { callId: 'c-1', tool: 'shell', input: { command } },
    );
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'policy' });
    expect(answer.reason).toStartWith(`policy deny: shell ${words}: `);
  });

  test('has one row above for every shell deny rule', () => {
    const denies = policyOf(['shell']).rules.filter((rule) => rule.effect === 'deny');
    expect(denies.map((rule) => (rule.args ?? []).join(' ')).toSorted()).toEqual(
      ruleRows.map(([, words]) => words).toSorted(),
    );
  });

  test('a project that allows installs lets its sessions install, and keeps every other deny rule', async () => {
    const decide = async (installs: boolean, command: string): Promise<string> =>
      (
        await judge(
          {
            ...unattended,
            policy: policyOf(['fs.read', 'fs.edit', 'shell'], { root: '/', globs: [] }, installs),
          },
          { callId: 'c-1', tool: 'shell', input: { command } },
        )
      ).decision;
    expect([
      await decide(true, 'yarn install'),
      await decide(false, 'yarn install'),
      await decide(true, 'git push'),
      await decide(true, 'sudo ls'),
    ]).toEqual(['allow', 'deny', 'deny', 'deny']);
  });

  test('lets a read-only session write its private /tmp, never the slot', async () => {
    const policy = policyOf(['fs.read', 'fs.search', 'shell.scratch']);
    const decision = async (command: string): Promise<string> =>
      (
        await judge(
          { ...unattended, policy },
          { callId: 'c-1', tool: 'shell.scratch', input: { command } },
        )
      ).decision;
    expect([
      await decision('go test ./... > /tmp/out.txt'),
      await decision('go test ./... > out.txt'),
    ]).toEqual(['allow', 'deny']);
  });

  test('gives no tool to an agent that names none', () => {
    expect(policyOf([]).rules).toEqual([]);
  });
});

describe('policyOf with never_edit paths', () => {
  const slot = '/srv/slots/run-1';
  const tools = ['fs.read', 'fs.search', 'fs.edit', 'shell'] as const;
  const policy = policyOf(tools, { root: slot, globs: ['certs/**'] });

  test.each([
    ['fs.read', { file_path: `${slot}/certs/key.pem` }],
    ['fs.search', { pattern: 'BEGIN', path: 'certs/ca' }],
    ['fs.edit', { file_path: `${slot}/certs/key.pem`, old_string: 'a', new_string: 'b' }],
    ['fs.edit', { path: 'certs/ca/root.pem', before: 'a', after: 'b' }],
    ['shell', { command: 'cat certs/key.pem' }],
    ['shell', { command: 'grep -n BEGIN certs/key.pem' }],
    ['shell', { command: 'wc -l < certs/key.pem' }],
    ['shell', { command: 'echo key > certs/key.pem' }],
    ['shell', { command: 'cp /tmp/new.pem certs/key.pem' }],
    ['shell', { command: "sed -i 's/a/b/' certs/key.pem" }],
  ] as const)(
    'denies %s %p under a never_edit glob, telling the agent why',
    async (tool, input) => {
      const answer = await judge({ ...unattended, policy }, { callId: 'c-1', tool, input });
      expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'policy' });
      expect(answer.reason).toContain('never_edit');
    },
  );

  test.each([
    ['fs.edit', { file_path: `${slot}/src/a.ts`, old_string: 'a', new_string: 'b' }],
    ['fs.read', { file_path: `${slot}/src/a.ts` }],
    ['shell', { command: 'cat src/a.ts' }],
    ['shell', { command: 'cp src/a.ts src/b.ts' }],
  ] as const)('allows %s %p', async (tool, input) => {
    const answer = await judge({ ...unattended, policy }, { callId: 'c-1', tool, input });
    expect(answer).toMatchObject({ decision: 'allow', clearedBy: 'policy' });
  });

  test('adds no rule for a project that lists none, so a protected path is edited like any other', async () => {
    expect(policyOf(tools, { root: slot, globs: [] })).toEqual(policyOf(tools));
    const answer = await judge(
      { ...unattended, policy: policyOf(tools, { root: slot, globs: [] }) },
      { callId: 'c-1', tool: 'shell', input: { command: 'echo key > certs/key.pem' } },
    );
    expect(answer.decision).toBe('allow');
  });
});

describe('accessOf', () => {
  test.each([
    [['fs.read', 'fs.search', 'shell.readonly'], 'read-only'],
    [['fs.read', 'shell.scratch', 'memory.capture'], 'read-only'],
    [['fs.read', 'fs.edit'], 'read-write'],
    [['shell'], 'read-write'],
    [['logs.read', 'memory.recall'], 'read-only'],
  ] as const)('reads %p as %s', (tools, access) => {
    expect(accessOf(tools)).toBe(access);
  });
});

describe('askerOf', () => {
  const request = { callId: 'call-1', tool: 'shell', input: { command: 'ls' } };

  test('denies an ask with a logged reason when no reviewer is configured', async () => {
    const { logger, lines } = keptLogger();
    const answer = await askerOf(undefined, logger, 'session-1')(request, signal);
    expect(answer).toMatchObject({ decision: 'deny', clearedBy: 'reviewer' });
    expect(answer.reason).toBeDefined();
    expect(lines).toEqual([
      {
        message: 'tool call denied: no reviewer is configured',
        fields: { session: 'session-1', callId: 'call-1', tool: 'shell' },
      },
    ]);
  });

  test('sends an ask to the reviewer when one is configured', async () => {
    const { logger, lines } = keptLogger();
    const asker = askerOf(
      () => Promise.resolve({ decision: 'allow', clearedBy: 'reviewer' }),
      logger,
      'session-1',
    );
    expect(await asker(request, signal)).toEqual({ decision: 'allow', clearedBy: 'reviewer' });
    expect(lines).toEqual([]);
  });
});

describe('openGuard', () => {
  const base = {
    socket: '/srv/sessions/one.sock',
    policy: policyOf(['fs.read']),
    ask: askerOf(undefined, keptLogger().logger, 'session-1'),
    sessionId: 'session-1',
  };

  test('refuses with error_session_guard_unavailable when the socket cannot listen', () => {
    const opened = openGuard(() => ({ ok: false, error: 'address in use' }), {
      ...base,
      logger: keptLogger().logger,
      checks: { folder: '/srv/slots/run-1', commands: [] },
      journal: () => undefined,
    });
    expect(opened.ok ? undefined : opened.error.code).toBe('error_session_guard_unavailable');
  });

  test('listens with the policy, a bounded ask, and logs each decision with its session', () => {
    const { logger, lines } = keptLogger();
    const seen: GuardOptions[] = [];
    const opened = openGuard(
      (options) => {
        seen.push(options);
        return {
          ok: true,
          value: { socket: options.socket, [Symbol.asyncDispose]: () => Promise.resolve() },
        };
      },
      {
        ...base,
        logger,
        checks: { folder: '/srv/slots/run-1', commands: [] },
        journal: () => undefined,
      },
    );
    expect(opened.ok).toBe(true);
    expect(seen[0]?.socket).toBe('/srv/sessions/one.sock');
    expect(seen[0]?.policy).toEqual(base.policy);
    expect(seen[0]?.askTimeoutMilliseconds).toBeLessThan(120_000);
    seen[0]?.record(
      { type: 'tool.decided', callId: 'call-1', decision: 'deny', clearedBy: 'policy' },
      'policy deny: shell curl',
    );
    expect(lines).toEqual([
      {
        message: 'tool decided',
        fields: {
          session: 'session-1',
          callId: 'call-1',
          decision: 'deny',
          clearedBy: 'policy',
          reason: 'policy deny: shell curl',
        },
      },
    ]);
  });
});

describe('the declared checks and the journal of denials', () => {
  test("passes the project's checks and their folder to the guard, and journals each denial with its reason", () => {
    const seen: GuardOptions[] = [];
    const journaled: ToolDecided[] = [];
    const checks = { folder: '/srv/slots/run-1', commands: [{ run: 'bun test' }] };
    openGuard(
      (options) => {
        seen.push(options);
        return {
          ok: true,
          value: { socket: options.socket, [Symbol.asyncDispose]: () => Promise.resolve() },
        };
      },
      {
        socket: '/srv/sessions/one.sock',
        policy: policyOf(['shell']),
        ask: askerOf(undefined, keptLogger().logger, 'session-1'),
        sessionId: 'session-1',
        logger: keptLogger().logger,
        checks,
        journal: (event) => {
          journaled.push(event);
        },
      },
    );
    expect(seen[0]?.checks).toEqual(checks);
    seen[0]?.record(
      { type: 'tool.decided', callId: 'call-1', decision: 'allow', clearedBy: 'policy' },
      'a check the project declares',
    );
    seen[0]?.record(
      { type: 'tool.decided', callId: 'call-2', decision: 'deny', clearedBy: 'policy' },
      'policy deny: shell curl',
    );
    expect(journaled).toEqual([
      {
        type: 'tool.decided',
        callId: 'call-2',
        decision: 'deny',
        clearedBy: 'policy',
        reason: 'policy deny: shell curl',
      },
    ]);
  });

  test("puts each denial in the turn before the runtime's next event, in place of the runtime's own report of it", async () => {
    const denial: ToolDecided = {
      type: 'tool.decided',
      callId: 'call-1',
      decision: 'deny',
      clearedBy: 'policy',
      reason: 'policy deny: shell curl',
    };
    const denials: ToolDecided[] = [];
    const turn = async function* (): AsyncGenerator<RuntimeEvent> {
      yield { type: 'model.text', text: 'trying' };
      denials.push(denial);
      yield { type: 'tool.decided', callId: 'call-1', decision: 'deny', clearedBy: 'policy' };
      yield { type: 'turn.ended', outcome: 'completed' };
    };
    expect(await Array.fromAsync(journalDenials(turn(), denials))).toEqual([
      { type: 'model.text', text: 'trying' },
      denial,
      { type: 'turn.ended', outcome: 'completed' },
    ]);
    expect(denials).toEqual([]);
  });
});
