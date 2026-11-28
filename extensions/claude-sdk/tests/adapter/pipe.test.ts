import { describe, expect, test } from 'bun:test';
import type { SessionPipe } from '@edgar/runtime';
import { pipeProcess } from '../../src/adapter/pipe';

/**
 * Builds a session pipe that records what the SDK writes and how often it is killed.
 * @param written Where stdin chunks go, as text.
 * @param kills Where each kill is counted.
 * @returns The pipe.
 */
function recordingPipe(written: string[], kills: string[]): SessionPipe {
  return {
    stdin: new WritableStream({
      write: (chunk) => {
        written.push(new TextDecoder().decode(chunk));
      },
    }),
    stdout: new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode('{"type":"result"}\n'));
        controller.close();
      },
    }),
    exited: Promise.resolve(0),
    kill: () => {
      kills.push('kill');
      return Promise.resolve();
    },
  };
}

describe('the SDK process over a session pipe', () => {
  test('reads stdout, writes stdin, reports the exit code and kills through the pipe', async () => {
    const written: string[] = [];
    const kills: string[] = [];
    const process = pipeProcess(recordingPipe(written, kills));
    const exited = new Promise((resolve) => {
      process.once('exit', resolve);
    });
    const output = (await Array.fromAsync(process.stdout)).map((chunk) => String(chunk)).join('');
    await new Promise((resolve) => {
      process.stdin.write('{"type":"user"}\n', resolve);
    });
    expect([
      output,
      await exited,
      process.exitCode,
      process.kill('SIGKILL'),
      process.killed,
    ]).toEqual(['{"type":"result"}\n', 0, 0, true, true]);
    expect([written, kills]).toEqual([['{"type":"user"}\n'], ['kill']]);
  });
});
