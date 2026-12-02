import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { viewport } from './page.ts';
import { wire, type Page } from './wire.ts';

/** A running browser: opens a page with storage of its own, which is closed with it, or says why not. */
export interface Browser {
  readonly open: () => Promise<
    | { readonly ok: true; readonly page: Page; readonly close: () => Promise<void> }
    | { readonly ok: false; readonly reason: string }
  >;
  readonly kill: () => void;
}

/** The flags of a browser that draws the same thing twice, opens no port and asks no one anything. */
const flags = [
  '--headless=new',
  '--remote-debugging-pipe',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--hide-scrollbars',
  '--mute-audio',
  '--force-color-profile=srgb',
  '--font-render-hinting=none',
  '--disable-lcd-text',
  '--lang=en-US',
  `--window-size=${viewport.width},${viewport.height}`,
];

/**
 * Starts the browser with a fresh profile, spoken to over a pipe.
 * @param path The browser's program.
 * @returns The browser.
 */
export async function started(path: string): Promise<Browser> {
  const profile = await mkdtemp(join(tmpdir(), 'profile-'));
  const child = spawn(path, [...flags, `--user-data-dir=${profile}`, 'about:blank'], {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', HOME: profile, TMPDIR: profile, LANG: 'C.UTF-8', TZ: 'UTC' },
  });
  const [, , , input, output] = child.stdio;
  if (!input || !output || !('write' in input) || !('read' in output))
    return {
      open: () => Promise.resolve({ ok: false, reason: 'no pipe' }),
      kill: () => {
        child.kill();
      },
    };
  let said = '';
  child.stderr?.on('data', (chunk: Uint8Array) => {
    said = (said + new TextDecoder().decode(chunk)).slice(-500);
  });
  const browser = wire(input, output);
  for (const pipe of [input, output])
    pipe.on('error', () => {
      browser.end('the pipe closed');
    });
  child.once('error', (error) => browser.end(`the browser did not start: ${error.message}`));
  child.once('close', () =>
    browser.end(`the browser ended: ${said.trim().split('\n').at(-1) ?? ''}`),
  );
  return {
    kill: () => {
      child.kill('SIGKILL');
    },
    open: async () => {
      const context = await browser.call('Target.createBrowserContext');
      if (!context.ok) return context;
      const { browserContextId } = context.value;
      const target = await browser.call('Target.createTarget', {
        url: 'about:blank',
        browserContextId,
      });
      if (!target.ok) return target;
      const { targetId } = target.value;
      const attached = await browser.call('Target.attachToTarget', { targetId, flatten: true });
      if (!attached.ok) return attached;
      const page = browser.page(String(attached.value['sessionId']));
      const close = async (): Promise<void> => {
        page.close();
        await browser.call('Target.disposeBrowserContext', { browserContextId });
      };
      return { ok: true, page, close };
    },
  };
}
