import { describe, expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { wire } from '../../src/program/wire.ts';

/**
 * Builds a wire over two streams the test holds.
 * @param patience How long a call waits.
 * @returns The wire, what it sent, and a way to send it a message.
 */
function world(patience = 1000) {
  const input = new PassThrough();
  const output = new PassThrough();
  const sent: unknown[] = [];
  input.on('data', (chunk: Buffer) => {
    for (const part of chunk.toString().split('\0')) if (part !== '') sent.push(JSON.parse(part));
  });
  const say = (message: unknown): void => {
    output.write(`${JSON.stringify(message)}\0`);
  };
  return { browser: wire(input, output, patience), sent, say, output };
}

describe('wire', () => {
  test('gives each answer to its own call, out of order', async () => {
    const { browser, sent, say } = world();
    const first = browser.call('A.one');
    const second = browser.call('A.two', { x: 1 });
    say({ id: 2, result: { b: 2 } });
    say({ id: 1, result: { a: 1 } });
    expect(await first).toEqual({ ok: true, value: { a: 1 } });
    expect(await second).toEqual({ ok: true, value: { b: 2 } });
    expect(sent).toEqual([
      { id: 1, method: 'A.one', params: {} },
      { id: 2, method: 'A.two', params: { x: 1 } },
    ]);
  });

  test('gives the reason of a refused call', async () => {
    const { browser, say } = world();
    const call = browser.call('A.one');
    say({ id: 1, error: { message: 'no such thing' } });
    expect(await call).toEqual({ ok: false, reason: 'no such thing' });
  });

  test('reads messages cut anywhere, inside a character too', async () => {
    const { browser, output } = world();
    const call = browser.call('A.one');
    const bytes = Buffer.from(`${JSON.stringify({ id: 1, result: { word: 'é' } })}\0`);
    for (const byte of bytes) output.write(Buffer.from([byte]));
    expect(await call).toEqual({ ok: true, value: { word: 'é' } });
  });

  test('gives a page its own events and puts its session on its calls', async () => {
    const { browser, sent, say } = world();
    const heard: string[] = [];
    const page = browser.page('s1');
    page.listen((method) => {
      heard.push(method);
    });
    say({ method: 'Page.mine', params: {}, sessionId: 's1' });
    say({ method: 'Page.other', params: {}, sessionId: 's2' });
    const call = page.call('Page.enable');
    say({ id: 1, result: {}, sessionId: 's1' });
    await call;
    expect(heard).toEqual(['Page.mine']);
    expect(sent).toEqual([{ id: 1, method: 'Page.enable', params: {}, sessionId: 's1' }]);
  });

  test('a page let go hears nothing more', async () => {
    const { browser, say } = world();
    const heard: string[] = [];
    const page = browser.page('s1');
    page.listen((method) => {
      heard.push(method);
    });
    page.close();
    say({ method: 'Page.mine', params: {}, sessionId: 's1' });
    const call = browser.call('A.one');
    say({ id: 1, result: {} });
    await call;
    expect(heard).toEqual([]);
  });

  test('a call the browser never answers ends by itself, and its late answer is dropped', async () => {
    const { browser, say } = world(5);
    expect(await browser.call('A.one')).toEqual({ ok: false, reason: 'no answer to A.one' });
    say({ id: 1, result: {} });
    const second = browser.call('A.two');
    say({ id: 2, result: { b: 2 } });
    expect(await second).toEqual({ ok: true, value: { b: 2 } });
  });

  test('once the browser is gone, every call answers so', async () => {
    const { browser } = world();
    const waiting = browser.call('A.one');
    browser.end('the browser ended');
    expect(await waiting).toEqual({ ok: false, reason: 'the browser ended' });
    expect(await browser.call('A.two')).toEqual({ ok: false, reason: 'the browser ended' });
  });
});
