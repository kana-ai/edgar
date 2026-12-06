import { describe, expect, test } from 'bun:test';
import { glanced } from '../../src/program/page.ts';
import type { Answer, Fields, Listener, Page } from '../../src/program/wire.ts';

const address = 'http://127.0.0.1:4000';
const waits = { quiet: 1, settle: 20, page: 200 };
const plain = { text: 'hello', blank: false, links: [] };

/**
 * Says what the page's document answered.
 * @param status The status.
 * @returns The event.
 */
function document(status: number): readonly [string, Fields] {
  return [
    'Network.responseReceived',
    { requestId: 'd', frameId: 'main', type: 'Document', response: { status, url: `${address}/` } },
  ];
}

/**
 * Says that the page asked for something, which is not answered.
 * @param requestId The request.
 * @param type What it asked for.
 * @returns The event.
 */
function asked(requestId: string, type: string): readonly [string, Fields] {
  return ['Network.requestWillBeSent', { requestId, type, request: { url: `${address}/x` } }];
}

/**
 * Builds a page that answers what the test gives and, when opened, sends the given events and says it loaded.
 * @param given What the page's script reads, its events, and the answers of methods over the plain ones.
 * @returns The page and the calls it got.
 */
function pageOf(
  given: {
    readonly facts?: Fields;
    readonly events?: readonly (readonly [string, Fields])[];
    readonly answers?: Readonly<Record<string, Answer | Promise<Answer>>>;
    readonly loads?: boolean;
  } = {},
) {
  const calls: (readonly [string, Fields])[] = [];
  const listeners: Listener[] = [];
  const page: Page = {
    close: () => undefined,
    listen: (listener) => {
      listeners.push(listener);
    },
    call: async (method, parameters = {}) => {
      calls.push([method, parameters]);
      if (method === 'Page.navigate') {
        for (const [name, fields] of given.events ?? [document(200)])
          for (const listener of listeners) listener(name, fields);
        if (given.loads !== false)
          for (const listener of listeners) listener('Page.loadEventFired', {});
      }
      const answer = given.answers?.[method];
      if (answer !== undefined) return answer;
      if (method === 'Page.navigate') return { ok: true, value: { frameId: 'main' } };
      if (method === 'Page.getLayoutMetrics')
        return { ok: true, value: { cssContentSize: { width: 1280, height: 9000.4 } } };
      if (method === 'Page.captureScreenshot') return { ok: true, value: { data: 'cG5n' } };
      return { ok: true, value: { result: { value: given.facts ?? plain } } };
    },
  };
  return { page, calls };
}

describe('glanced', () => {
  test('takes the whole page up to the tallest picture, with what a person would read', async () => {
    const { page, calls } = pageOf({ facts: { text: 'hello', blank: false, links: ['/b'] } });
    expect(await glanced(page, address, '/a', waits)).toEqual({
      status: 200,
      picture: new Uint8Array(Buffer.from('png')),
      withheld: null,
      lost: [],
      errors: 0,
      text: 'hello',
      links: ['/b'],
    });
    const taken = calls.find(([method]) => method === 'Page.captureScreenshot')?.[1];
    expect(taken).toEqual({
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 1280, height: 4000, scale: 1 },
    });
  });

  test('stops motion, the clock and chance before the page runs', async () => {
    const { page, calls } = pageOf();
    await glanced(page, address, '/', waits);
    const methods = calls.map(([method]) => method);
    const frozen = methods.indexOf('Page.addScriptToEvaluateOnNewDocument');
    expect(frozen).toBeGreaterThan(-1);
    expect(frozen).toBeLessThan(methods.indexOf('Page.navigate'));
    expect(calls.find(([method]) => method === 'Emulation.setEmulatedMedia')?.[1]).toEqual({
      features: [
        { name: 'prefers-reduced-motion', value: 'reduce' },
        { name: 'prefers-color-scheme', value: 'light' },
      ],
    });
  });

  test('withholds a page that does not answer 200, shows nothing or is a template', async () => {
    const lost = await glanced(pageOf({ events: [document(404)] }).page, address, '/', waits);
    expect([lost.status, lost.withheld, lost.picture]).toEqual([404, 'status', undefined]);
    const blank = pageOf({ facts: { text: '', blank: true, links: [] } });
    expect((await glanced(blank.page, address, '/', waits)).withheld).toBe('blank');
    for (const text of ['Hi {{ .Name }}', '{% block x %}', 'a <%= name %>']) {
      const template = pageOf({ facts: { text, blank: false, links: [] } });
      expect((await glanced(template.page, address, '/', waits)).withheld).toBe('template');
    }
  });

  test('takes the status of the page itself, not of a frame in it', async () => {
    const frame: readonly [string, Fields] = [
      'Network.responseReceived',
      { requestId: 'f', frameId: 'other', type: 'Document', response: { status: 500, url: 'x' } },
    ];
    const { page } = pageOf({ events: [document(200), frame] });
    expect((await glanced(page, address, '/', waits)).status).toBe(200);
  });

  test('names the files the page asked for and did not get, each once', async () => {
    const from = (requestId: string, url: string): readonly [string, Fields] => [
      'Network.requestWillBeSent',
      { requestId, request: { url } },
    ];
    const events: readonly (readonly [string, Fields])[] = [
      document(200),
      [
        'Network.responseReceived',
        {
          requestId: '1',
          frameId: 'main',
          type: 'Stylesheet',
          response: { status: 404, url: `${address}/a.css?v=2` },
        },
      ],
      from('2', 'https://cdn.example.com/x.js?token=1'),
      ['Network.loadingFailed', { requestId: '2', type: 'Script' }],
      from('3', 'https://cdn.example.com/x.js'),
      ['Network.loadingFailed', { requestId: '3', type: 'Script' }],
      from('4', `${address}/left.png`),
      ['Network.loadingFailed', { requestId: '4', type: 'Image', canceled: true }],
      from('5', `${address}/data`),
      ['Network.loadingFailed', { requestId: '5', type: 'Other' }],
    ];
    const seen = await glanced(pageOf({ events }).page, address, '/', waits);
    expect(seen.lost).toEqual(['/a.css', 'cdn.example.com/x.js']);
    expect(seen.picture).toBeDefined();
  });

  test('counts the errors scripts throw', async () => {
    const thrown: readonly [string, Fields] = ['Runtime.exceptionThrown', {}];
    const { page } = pageOf({ events: [document(200), thrown, thrown] });
    expect((await glanced(page, address, '/', waits)).errors).toBe(2);
  });

  test('answers a dialog, so it does not stop the page', async () => {
    const { page, calls } = pageOf({
      events: [document(200), ['Page.javascriptDialogOpening', { type: 'alert' }]],
    });
    await glanced(page, address, '/', waits);
    expect(calls).toContainEqual(['Page.handleJavaScriptDialog', { accept: false }]);
  });

  test('does not wait for a stream that stays open', async () => {
    const events = [document(200), asked('s', 'EventSource'), asked('b', 'Ping')];
    const started = performance.now();
    const long = { quiet: 1, settle: 4000, page: 9000 };
    const seen = await glanced(pageOf({ events }).page, address, '/', long);
    expect(seen.picture).toBeDefined();
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test('waits once, not twice, for an answer that does not come, and shows the page as it is', async () => {
    const events = [document(200), asked('x', 'Fetch')];
    const started = performance.now();
    const seen = await glanced(pageOf({ events }).page, address, '/', {
      quiet: 1,
      settle: 1000,
      page: 9000,
    });
    const took = performance.now() - started;
    expect(seen.picture).toBeDefined();
    expect(took).toBeGreaterThan(990);
    expect(took).toBeLessThan(1700);
  });

  test.each([
    ['a page that was quiet', [], 400],
    ['a page whose time to settle was over', [asked('x', 'Fetch')], 60],
  ])('waits for what %s asks for once it is at rest', async (_page, events, takes) => {
    const { page } = pageOf({ events: [document(200), ...events] });
    const listeners: Listener[] = [];
    const order: string[] = [];
    const late: Page = {
      ...page,
      listen: (listener) => {
        listeners.push(listener);
        page.listen(listener);
      },
      call: async (method, parameters) => {
        const answer = await page.call(method, parameters);
        order.push(method);
        if (method !== 'Runtime.evaluate' || order.includes('image')) return answer;
        for (const listener of listeners) listener(...asked('i', 'Image'));
        setTimeout(() => {
          order.push('image');
          for (const listener of listeners) listener('Network.loadingFinished', { requestId: 'i' });
        }, takes);
        return answer;
      },
    };
    await glanced(late, address, '/', { quiet: 1, settle: 1000, page: 9000 });
    expect(order.indexOf('image')).toBeGreaterThan(-1);
    expect(order.indexOf('image')).toBeLessThan(order.indexOf('Page.captureScreenshot'));
  });

  test('gives up on a page that takes too long', async () => {
    const never = new Promise<Answer>(() => undefined);
    const hung = pageOf({ answers: { 'Runtime.evaluate': never } });
    expect((await glanced(hung.page, address, '/', waits)).withheld).toBe('late');
  });

  test('says why the browser could not draw a page', async () => {
    for (const method of ['Page.enable', 'Page.navigate', 'Page.captureScreenshot']) {
      const reasons: string[] = [];
      const { page } = pageOf({ answers: { [method]: { ok: false, reason: `no ${method}` } } });
      const seen = await glanced(page, address, '/', waits, (reason) => {
        reasons.push(reason);
      });
      expect([seen.withheld, seen.picture, reasons]).toEqual([
        'failed',
        undefined,
        [`no ${method}`],
      ]);
    }
    const reasons: string[] = [];
    const thrown = { ok: true, value: { exceptionDetails: { text: 'boom' } } } as const;
    const { page } = pageOf({ answers: { 'Runtime.evaluate': thrown } });
    const seen = await glanced(page, address, '/', waits, (reason) => {
      reasons.push(reason);
    });
    expect([seen.withheld, reasons]).toEqual(['failed', ['boom']]);
  });

  test('takes a page that never says it loaded once the wait is over', async () => {
    const { page } = pageOf({ loads: false });
    expect((await glanced(page, address, '/', waits)).picture).toBeDefined();
  });

  test('withholds a picture or a text that is too large', async () => {
    const large = Buffer.alloc(3 * 1024 * 1024 + 1).toString('base64');
    const picture = pageOf({
      answers: { 'Page.captureScreenshot': { ok: true, value: { data: large } } },
    });
    const seen = await glanced(picture.page, address, '/', waits);
    expect([seen.withheld, seen.picture]).toEqual(['large', undefined]);
    const text = pageOf({ facts: { text: 'a'.repeat(80_001), blank: false, links: [] } });
    const long = await glanced(text.page, address, '/', waits);
    expect([long.withheld, long.text]).toEqual(['large', '']);
  });

  test('takes only links it can ask this site for', async () => {
    const links = [
      '/b',
      '//elsewhere',
      'javascript:x',
      7,
      '/c',
      '/b',
      '/d.zip',
      '/e.HTML',
      '/f/',
      '/g h',
      '/i\n',
      '/é',
    ];
    const { page } = pageOf({ facts: { text: 'x', blank: false, links } });
    expect((await glanced(page, address, '/', waits)).links).toEqual([
      '/b',
      '/c',
      '/e.HTML',
      '/f/',
    ]);
  });

  test('withholds a page that sent the reader to a sign-in, and shows the sign-in itself', async () => {
    const facts = { ...plain, path: '/sign-in', asks: true };
    expect((await glanced(pageOf({ facts }).page, address, '/', waits)).withheld).toBe('login');
    const own = await glanced(pageOf({ facts }).page, address, '/sign-in', waits);
    expect(own.withheld).toBeNull();
    const story = { ...plain, path: '/iframe.html', asks: true };
    const asked = await glanced(pageOf({ facts: story }).page, address, '/iframe.html?id=a', waits);
    expect(asked.withheld).toBeNull();
    const moved = { ...plain, path: '/home', asks: false };
    const { withheld } = await glanced(pageOf({ facts: moved }).page, address, '/', waits);
    expect(withheld).toBeNull();
  });
});
