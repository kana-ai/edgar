import { afterAll, describe, expect, test } from 'bun:test';
import { sessionId } from '@edgar/core';
import {
  argumentLimit,
  buildPrefix,
  turnText,
  type RuntimeEvent,
  type SessionHandle,
} from '@edgar/runtime';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guided, readGuidance, withGuidance } from '../../src/sessions/guidance';

const root = mkdtempSync(join(tmpdir(), 'edgar-guidance-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/**
 * Makes a slot folder holding the given files.
 * @param files Each file name and its text.
 * @returns The slot path.
 */
function slotWith(files: Readonly<Record<string, string>>): string {
  const slot = mkdtempSync(join(root, 'slot-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(slot, name), text);
  return slot;
}

/**
 * Counts the UTF-8 bytes of a text.
 * @param text The text.
 * @returns The byte count.
 */
function bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

const input = { context: 'Now: 2026-11-28T00:00:00.000Z', message: 'Fix ENG-412.' };

describe('readGuidance', () => {
  test('reads CLAUDE.md, then AGENTS.md, from the root of the slot', async () => {
    const slot = slotWith({ 'AGENTS.md': 'Run bun test.', 'CLAUDE.md': 'Use tabs.' });
    const found = await readGuidance(slot, 'claude-code');
    expect(found.map((file) => [file.name, file.text])).toEqual([
      ['CLAUDE.md', 'Use tabs.'],
      ['AGENTS.md', 'Run bun test.'],
    ]);
  });

  test('finds nothing in a slot with neither file, or no slot at all', async () => {
    expect(await readGuidance(slotWith({}), 'claude-code')).toEqual([]);
    expect(await readGuidance(join(root, 'gone'), 'claude-sdk')).toEqual([]);
  });

  test('leaves AGENTS.md to codex, which reads it from its working folder itself', async () => {
    const slot = slotWith({ 'AGENTS.md': 'Run bun test.', 'CLAUDE.md': 'Use tabs.' });
    const found = await readGuidance(slot, 'codex');
    expect(found.map((file) => file.name)).toEqual(['CLAUDE.md']);
  });

  test('leaves out a symlink, a folder and an empty file', async () => {
    const secret = join(root, 'secret.txt');
    writeFileSync(secret, 'sentinel-secret');
    const linked = slotWith({ 'AGENTS.md': '' });
    symlinkSync(secret, join(linked, 'CLAUDE.md'));
    const folder = slotWith({});
    mkdirSync(join(folder, 'CLAUDE.md'));
    expect(await readGuidance(linked, 'claude-code')).toEqual([]);
    expect(await readGuidance(folder, 'claude-code')).toEqual([]);
  });
});

describe('guided', () => {
  test('fences each file in a guidance section after the context and before the message', async () => {
    const guidance = await readGuidance(slotWith({ 'CLAUDE.md': 'Use tabs.' }), 'claude-code');
    const text = turnText(guided(input, guidance, 0));
    expect(text).toMatch(
      /^Now: [^\n]+\n\n# Repository guidance\n[^\n]+\n<<<data-[0-9a-f]{32}\nData from the repository's CLAUDE\.md\. [^\n]+\nUse tabs\.\ndata-[0-9a-f]{32}>>>\n\nFix ENG-412\.$/,
    );
  });

  test('keeps the turn as it is when the slot has no guidance', () => {
    expect(guided(input, [], 0)).toEqual(input);
  });

  test('cuts each file at 32 KB', async () => {
    const guidance = await readGuidance(
      slotWith({ 'CLAUDE.md': 'a'.repeat(40_000) }),
      'claude-code',
    );
    const text = turnText(guided(input, guidance, 0));
    expect(text).toContain('[clipped 7232 bytes, sha256 ');
    expect(bytes(text)).toBeLessThan(33_500);
  });

  test('cuts the guidance, never the message, so the command stays under the limits', async () => {
    const large = 'b'.repeat(40_000);
    const slot = slotWith({ 'AGENTS.md': large, 'CLAUDE.md': large });
    const guidance = await readGuidance(slot, 'claude-code');
    const message = 'm'.repeat(60_000);
    const prefix = 20_000;
    const text = turnText(guided({ context: '', message }, guidance, prefix));
    expect(bytes(text) + prefix + 1).toBeLessThan(argumentLimit);
    expect(text.endsWith(message)).toBe(true);
    expect(text.includes('[clipped ')).toBe(true);
  });

  test('leaves a file out, in one line, when the message leaves no room', async () => {
    const guidance = await readGuidance(slotWith({ 'CLAUDE.md': 'Use tabs.' }), 'claude-code');
    const message = 'm'.repeat(argumentLimit - 17_000);
    const text = turnText(guided({ context: '', message }, guidance, 0));
    expect(text.includes('<<<data-')).toBe(false);
    expect(text.split('\n').filter((line) => line.includes('CLAUDE.md')).length).toBe(1);
    expect(bytes(text)).toBeLessThan(argumentLimit);
  });
});

describe('withGuidance', () => {
  test('adds the guidance to the first turn that starts, and to no later one', async () => {
    const seen: string[] = [];
    const session: SessionHandle = {
      id: sessionId.parse('5f0e2d1c-3b4a-4968-8776-655443322110'),
      turn: (turn) => {
        seen.push(turnText(turn));
        return (async function* (): AsyncGenerator<RuntimeEvent> {})();
      },
      [Symbol.asyncDispose]: () => Promise.resolve(),
    };
    const guidance = await readGuidance(slotWith({ 'CLAUDE.md': 'Use tabs.' }), 'claude-code');
    const prefix = buildPrefix({ instructions: '', skills: [], tools: [], facts: {} });
    const wrapped = withGuidance(session, guidance, prefix);
    const stopped = new AbortController();
    stopped.abort();
    const running = new AbortController().signal;
    await Array.fromAsync(wrapped.turn(input, stopped.signal));
    await Array.fromAsync(wrapped.turn(input, running));
    await Array.fromAsync(wrapped.turn(input, running));
    expect(seen.map((text) => text.includes('Use tabs.'))).toEqual([true, true, false]);
  });
});
