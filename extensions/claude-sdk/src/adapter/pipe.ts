import type { SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import type { SessionPipe } from '@edgar/runtime';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';

/** The SDK's view of a session pipe: node streams over the pipe's web streams, and one exit event when the process in the unit ends. */
class PipeProcess extends EventEmitter implements SpawnedProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  killed = false;
  exitCode: number | null = null;
  readonly #pipe: SessionPipe;

  /**
   * Wraps a pipe and reports its exit.
   * @param pipe The session pipe.
   */
  constructor(pipe: SessionPipe) {
    super();
    this.#pipe = pipe;
    this.stdin = Writable.fromWeb(pipe.stdin);
    this.stdout = Readable.fromWeb(pipe.stdout);
    pipe.exited.then(
      (code) => {
        this.exitCode = code;
        this.emit('exit', code, null);
      },
      () => {
        this.emit('exit', null, null);
      },
    );
  }

  /**
   * Kills the session's unit; the signal is not read, as the host always kills the whole unit.
   * @returns True: the kill was asked; shortcut: a failed kill is not reported here, since disposing the session kills the unit again through the launcher, which treats a gone unit as stopped.
   */
  kill(): boolean {
    this.killed = true;
    this.#pipe.kill().then(
      () => undefined,
      () => undefined,
    );
    return true;
  }
}

/**
 * Gives the SDK a session pipe as the process it spawned.
 * @param pipe The session pipe.
 * @returns The SDK process.
 */
export function pipeProcess(pipe: SessionPipe): SpawnedProcess {
  return new PipeProcess(pipe);
}
