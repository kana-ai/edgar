import { useState } from 'react';
import { Button } from '#ui/button/index';
import { StatusChip } from '#ui/data-display/index';
import { Notice, StatePage } from '#ui/feedback/index';
import { usePaged } from '#ui/navigation/index';
import { Add01Icon, ChatGptIcon, ClaudeIcon, Icon, Key01Icon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import { type Editing, PageTitle, Row, Section } from '#ui/screens/settings/sections/settings-rows';
import type { ModelKey } from '#ui/screens/settings/types';

/** The marks of the providers EDGAR ships, by provider id. */
const BRANDS: ReadonlyMap<string, typeof ClaudeIcon> = new Map([
  ['anthropic', ClaudeIcon],
  ['openai', ChatGptIcon],
]);

/**
 * Finds a provider's mark, the tile before a key's name; a provider with none shows a key.
 * @param provider The provider id.
 * @returns The icon.
 */
export const brandOf = (provider: string): typeof ClaudeIcon => BRANDS.get(provider) ?? Key01Icon;

/** What a key's last check found: works, limited or refused. */
export const KeyState = ({
  modelKey,
}: {
  modelKey: Pick<ModelKey, 'state' | 'checked' | 'limitedUntil'>;
}) => {
  switch (modelKey.state) {
    case 'active':
      return (
        <StatusChip
          state="succeeded"
          label={modelKey.checked === undefined ? 'Works' : `Works · checked ${modelKey.checked}`}
        />
      );
    case 'limited':
      return (
        <StatusChip
          state="parked"
          label={
            modelKey.limitedUntil === undefined
              ? 'Limited'
              : `Limited until ${modelKey.limitedUntil}`
          }
        />
      );
    case 'broken':
      return <StatusChip state="failed" label="Refused" />;
    default:
      modelKey.state satisfies never;
      throw new Error('unreachable');
  }
};

const helpOf = (modelKey: ModelKey): string => {
  if (modelKey.kind === 'subscription') return 'Subscription · serves every run, yours first';
  return modelKey.hint === undefined ? 'API key' : `API key · ends in ${modelKey.hint}`;
};

/** Test, busy until the check settles; a check that throws is a bug and is reported. */
export const TestButton = ({ name, onTest }: { name: string; onTest: () => Promise<void> }) => {
  const [testing, setTesting] = useState(false);
  return (
    <Button
      busy={testing}
      aria-label={`Test: ${name}`}
      onClick={() => {
        setTesting(true);
        onTest().then(
          () => {
            setTesting(false);
          },
          (bug: unknown) => {
            setTesting(false);
            reportError(bug);
          },
        );
      }}
    >
      Test
    </Button>
  );
};

const KeyRow = ({
  modelKey,
  onTest,
  onRemove,
}: {
  modelKey: ModelKey;
  onTest: (keyId: string) => Promise<void>;
  onRemove: (keyId: string) => void;
}) => {
  const name = modelKey.label;
  return (
    <>
      <Row
        lead={
          <span className="inline-flex h-7 w-5 shrink-0 items-center justify-center text-ink">
            <Icon icon={brandOf(modelKey.provider)} size={16} />
          </span>
        }
        label={name}
        help={helpOf(modelKey)}
      >
        <KeyState modelKey={modelKey} />
        <TestButton name={name} onTest={() => onTest(modelKey.id)} />
        <Button
          variant="quiet"
          aria-label={`Remove: ${name}`}
          onClick={() => {
            onRemove(modelKey.id);
          }}
        >
          Remove
        </Button>
      </Row>
      {modelKey.state === 'broken' ? (
        <Notice tone="bad" className="-mt-1.5 pb-3 text-[12.5px] leading-[18px]">
          {`${modelKey.providerName} refused this key. Runs skip it. Add a new key, then remove this one.`}
        </Notice>
      ) : null}
    </>
  );
};

export type KeysSectionProps = {
  /** Your own keys; left out when they did not load. */
  keys: readonly ModelKey[] | undefined;
  editing: Editing;
  onTest: (keyId: string) => Promise<void>;
  onRemove: (keyId: string) => void;
  onAdd: () => void;
  onRetry: () => void;
};

const AddButton = ({ onAdd }: { onAdd: () => void }) => (
  <Button variant="primary" startIcon={<Icon icon={Add01Icon} size={14} />} onClick={onAdd}>
    Add a model key
  </Button>
);

const KeyList = ({
  keys,
  onTest,
  onRemove,
}: {
  keys: readonly ModelKey[];
  onTest: (keyId: string) => Promise<void>;
  onRemove: (keyId: string) => void;
}) => {
  const [shown, pager] = usePaged(
    keys,
    keys.length === 1 ? 'key' : 'keys',
    'ps-0 pe-0',
    'Pages of keys',
  );
  return (
    <>
      {shown.map((modelKey) => (
        <KeyRow key={modelKey.id} modelKey={modelKey} onTest={onTest} onRemove={onRemove} />
      ))}
      {pager}
    </>
  );
};

/** Your own model keys, for every member, Admins included: a subscription serves every run of the workspace, yours first, and an API key pays only for the runs you start. */
export const KeysSection = ({
  keys,
  editing,
  onTest,
  onRemove,
  onAdd,
  onRetry,
}: KeysSectionProps) => (
  <>
    <PageTitle title="Model keys" editing={{ ...editing, readOnly: false }}>
      Your subscriptions serve every run of the workspace, yours first. Your API keys pay only for
      your runs. Only you see them here, Admins included.
    </PageTitle>
    <Section
      title="Your keys"
      description={
        keys === undefined || keys.length === 0
          ? undefined
          : 'EDGAR checks each key with one small model call. You never see a key again.'
      }
      action={keys === undefined || keys.length === 0 ? undefined : <AddButton onAdd={onAdd} />}
    >
      {keys === undefined ? (
        <StatePage
          size="section"
          className="pt-6"
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="Keys didn’t load"
          action={<Button onClick={onRetry}>Retry</Button>}
        >
          The server didn’t answer. Nothing was changed.
        </StatePage>
      ) : null}
      {keys?.length === 0 ? (
        <StatePage
          size="section"
          className="pt-6"
          figure={<Figure name="padlock" label="A padlock with no key in it" />}
          title="No model keys yet"
          action={<AddButton onAdd={onAdd} />}
        >
          Your runs use the members’ subscriptions, then the workspace’s keys. Add a subscription to
          serve every run, yours first, or an API key to pay for your own runs.
        </StatePage>
      ) : null}
      {keys === undefined || keys.length === 0 ? null : (
        <KeyList keys={keys} onTest={onTest} onRemove={onRemove} />
      )}
    </Section>
  </>
);
