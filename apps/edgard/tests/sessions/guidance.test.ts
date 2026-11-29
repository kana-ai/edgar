import { afterAll, describe, expect, test } from 'bun:test';
import { agentName, runId, sessionId, stepId } from '@edgar/core';
import {
  buildPrefix,
  turnText,
  type SessionHandle,
  type SessionSpec,
  type TurnInput,
} from '@edgar/runtime';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guided, readGuidance } from '../../src/sessions/guidance';

const folders: string[] = [];

afterAll(async () => {
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

/**
 * Makes a slot folder holding the given files.
 * @param files Each file name and its text.
 * @returns The folder.
 */
async function slotWith(files: Readonly<Record<string, string>>): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'edgar-guidance-'));
  folders.push(folder);
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  return folder;
}

/**
 * Builds a session spec with a prefix of the given instructions.
 * @param instructions The agent's instructions.
 * @returns The spec.
 */
function specWith(instructions: string): SessionSpec {
  return {
    sessionId: sessionId.parse(crypto.randomUUID()),
    runId: runId.parse(crypto.randomUUID()),
    stepId: stepId.parse(crypto.randomUUID()),
    parent: null,
    agent: { name: agentName.parse('builder'), model: 'sonnet', definitionSha256: '0'.repeat(64) },
    access: 'read-write',
    prefix: buildPrefix({ instructions, skills: [], tools: [], facts: {} }),
    tools: [],
    policy: { version: 1, rules: [] },
    slot: '/slot',
    guardSocket: '/s.sock',
    budget: { sessionCapMicroUsd: null, runCapMicroUsd: null },
    resume: false,
    deadline: new Date(Date.now() + 60_000),
  };
}

/**
 * Plays one turn of a guided fake session.
 * @param spec The session.
 * @param folder The slot.
 * @param input The turn.
 * @returns The text the session got.
 */
async function firstTurn(spec: SessionSpec, folder: string, input: TurnInput): Promise<string> {
  const seen: string[] = [];
  const session: SessionHandle = {
    id: spec.sessionId,
    turn: async function* (given: TurnInput) {
      seen.push(turnText(given));
      yield { type: 'turn.ended', outcome: 'completed' };
    },
    [Symbol.asyncDispose]: () => Promise.resolve(),
  };
  const handle = guided(session, await readGuidance(folder, 'claude-code'), spec);
  for await (const event of handle.turn(input, new AbortController().signal)) seen.push(event.type);
  return seen[0] ?? '';
}

const rules = Array.from({ length: 1_000 }, (_, index) => `rule ${index}`).join('\n');

describe('readGuidance', () => {
  test('reads CLAUDE.md then AGENTS.md for a Claude runtime', async () => {
    const folder = await slotWith({ 'AGENTS.md': 'agents\n', 'CLAUDE.md': 'claude\n' });
    const read = await readGuidance(folder, 'claude-code');
    expect(read.map((entry) => [entry.name, entry.text, entry.bytes])).toEqual([
      ['CLAUDE.md', 'claude\n', 7],
      ['AGENTS.md', 'agents\n', 7],
    ]);
  });

  test('reads only CLAUDE.md for Codex, which reads AGENTS.md from its working folder itself', async () => {
    const folder = await slotWith({ 'AGENTS.md': 'agents\n', 'CLAUDE.md': 'claude\n' });
    expect((await readGuidance(folder, 'codex')).map((entry) => entry.name)).toEqual(['CLAUDE.md']);
  });

  test('never follows a CLAUDE.md that links outside the slot', async () => {
    const outside = await slotWith({ 'secret.txt': 'acme-secret\n' });
    const folder = await slotWith({});
    await symlink(join(outside, 'secret.txt'), join(folder, 'CLAUDE.md'));
    expect(await readGuidance(folder, 'claude-code')).toEqual([]);
  });
});

describe('guided', () => {
  test('shrinks the guidance to fit the command line beside a large prefix, and says so', async () => {
    const folder = await slotWith({ 'CLAUDE.md': rules });
    const text = await firstTurn(specWith('x'.repeat(125_000)), folder, {
      message: 'Fix it.',
      context: '',
    });
    expect(text).toContain('rule 0\n');
    expect(text).toMatch(/CLAUDE\.md was cut to its first \d+ of 8889 bytes, at a line\./);
    expect(new TextEncoder().encode(text).byteLength).toBeLessThan(131_072 - 125_000);
  });

  test('leaves the guidance out when the turn has no room for it, and says so', async () => {
    const folder = await slotWith({ 'CLAUDE.md': rules });
    const text = await firstTurn(specWith('x'.repeat(130_000)), folder, {
      message: 'Fix it.',
      context: '',
    });
    expect(text).not.toContain('rule 0');
    expect(text).toContain('guidance was left out');
    expect(text.endsWith('Fix it.')).toBe(true);
  });

  test('puts the guidance ahead of the turn context', async () => {
    const folder = await slotWith({ 'CLAUDE.md': 'claude\n' });
    const text = await firstTurn(specWith('Build.'), folder, {
      message: 'Go.',
      context: 'Now: today',
    });
    expect(text.indexOf('claude\n')).toBeLessThan(text.indexOf('Now: today\n\nGo.'));
  });
});
