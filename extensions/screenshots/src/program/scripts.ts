/** Runs before any script of a page: the clock starts at one moment and moves by its readings alone, and chance always gives the same numbers. */
export const freeze = `(() => {
  const start = 1767225600000;
  let readings = 0;
  let seed = 1;
  const now = () => start + (readings += 1);
  const Real = Date;
  globalThis.Date = new Proxy(Real, {
    apply: () => new Real(now()).toString(),
    construct: (target, given, made) => Reflect.construct(target, given.length === 0 ? [now()] : given, made),
    get: (target, name) => (name === 'now' ? now : Reflect.get(target, name)),
  });
  Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
})()`;

/** Shows what only scrolling shows, goes back to the top, waits for fonts, and brings every animation to its end, or an endless one to its start. */
export const rest = `(async () => {
  const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
  const tall = Math.min(document.documentElement.scrollHeight, 4000);
  for (let top = 0; top < tall; top += innerHeight) { scrollTo({ top, behavior: 'instant' }); await frame(); }
  scrollTo({ top: 0, behavior: 'instant' });
  await document.fonts.ready;
  await frame();
  for (const animation of document.getAnimations()) {
    const { endTime } = animation.effect?.getComputedTiming() ?? { endTime: 0 };
    if (Number.isFinite(endTime)) animation.finish();
    else { animation.pause(); animation.currentTime = 0; }
  }
  for (const media of document.querySelectorAll('video, audio')) media.pause();
  document.activeElement?.blur?.();
  await frame();
  return { done: true };
})()`;

/** Reads what a person would: the text and what fields hold, whether the page shows nothing, and the pages of this site it links to, where it ended up and whether it asks for a password. */
export const read = `(() => {
  const fields = [...document.querySelectorAll('input, textarea')].map((field) => field.value);
  const words = (document.body?.innerText ?? '').trim();
  const text = [words, ...fields].join('\\n');
  const drawn = 'img, svg, canvas, video, input, button, select, textarea, iframe, object';
  const links = [...document.querySelectorAll('a[href]')].flatMap((link) =>
    URL.canParse(link.href) && new URL(link.href).origin === location.origin ? [new URL(link.href).pathname] : []);
  const asks = document.querySelector('input[type=password]') !== null;
  return { text, path: location.pathname, asks, blank: words === '' && document.querySelector(drawn) === null, links };
})()`;
