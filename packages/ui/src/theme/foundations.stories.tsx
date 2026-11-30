import type { Meta, StoryObj } from '#storybook/index';

const meta = { title: 'Foundations/Tokens' } satisfies Meta;

export default meta;

const COLORS = [
  ['Surfaces', ['canvas', 'panel', 'well', 'wash', 'hover', 'selected', 'glass', 'scrim']],
  ['Ink', ['ink', 'text', 'muted', 'faint', 'line', 'rule', 'grid', 'focus']],
  [
    'States',
    [
      'wait',
      'wait-soft',
      'run',
      'run-soft',
      'ok',
      'ok-soft',
      'bad',
      'bad-soft',
      'risk',
      'risk-soft',
      'now',
    ],
  ],
  [
    'Run parts',
    ['model', 'model-edge', 'model-ink', 'tool', 'tool-edge', 'tool-ink', 'stage', 'stage-edge'],
  ],
  ['Changes', ['add', 'add-soft', 'del', 'del-soft', 'frame-warning', 'frame-error']],
] as const;

const TYPE = [
  ['title', 'text-title font-semibold', 'Runs waiting on you'],
  ['section', 'text-section font-medium', 'Review, round 2'],
  ['toast', 'text-toast', 'Re-run started · R-2492'],
  ['body', 'text-body', 'PLAT-409 stops during Review, round 2.'],
  ['meta', 'text-meta text-muted', '4 min ago · $0.42'],
  ['label', 'text-label font-medium tracking-[0.5px] uppercase text-muted', 'Started'],
] as const;

const RADII = ['chip', 'control', 'card', 'tray', 'pill'] as const;
/** Only popups and toasts float; nothing at rest has a shadow. */
const SHADOWS = ['pop', 'toast'] as const;

export const Colors: StoryObj = {
  render: () => (
    <div className="flex flex-col gap-6">
      {COLORS.map(([group, names]) => (
        <section key={group} className="flex flex-col gap-2">
          <h3 className="m-0 text-section font-medium text-ink">{group}</h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3">
            {names.map((name) => (
              <figure key={name} className="m-0 flex flex-col gap-1.5">
                <span
                  className="h-12 rounded-control inset-ring-[0.5px] inset-ring-line"
                  style={{ background: `var(--color-${name})` }}
                />
                <figcaption className="font-mono text-meta text-muted">{name}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ))}
    </div>
  ),
};

export const Type: StoryObj = {
  render: () => (
    <dl className="m-0 grid grid-cols-[80px_1fr] items-baseline gap-x-6 gap-y-4">
      {TYPE.map(([name, classes, sample]) => (
        <div key={name} className="contents">
          <dt className="font-mono text-meta text-muted">{name}</dt>
          <dd className={`m-0 text-ink ${classes}`}>{sample}</dd>
        </div>
      ))}
    </dl>
  ),
};

export const RadiusAndShadow: StoryObj = {
  render: () => (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap gap-4">
        {RADII.map((name) => (
          <figure key={name} className="m-0 flex flex-col items-center gap-1.5">
            <span className="size-16 bg-wash" style={{ borderRadius: `var(--radius-${name})` }} />
            <figcaption className="font-mono text-meta text-muted">{name}</figcaption>
          </figure>
        ))}
      </div>
      <div className="flex flex-wrap gap-6">
        {SHADOWS.map((name) => (
          <figure key={name} className="m-0 flex flex-col items-center gap-1.5">
            <span
              className="h-16 w-28 rounded-card bg-panel"
              style={{ boxShadow: `var(--shadow-${name})` }}
            />
            <figcaption className="font-mono text-meta text-muted">{name}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  ),
};
