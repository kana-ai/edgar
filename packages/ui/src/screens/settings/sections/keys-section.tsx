import { useState } from 'react';
import { Button } from '#ui/button/index';
import { StatusChip, StatusIcon } from '#ui/data-display/index';
import { Notice, StatePage } from '#ui/feedback/index';
import { Add01Icon, ChatGptIcon, ClaudeIcon, Icon } from '#ui/icon/index';
import { Figure } from '#ui/screens/figures/index';
import {
  type Editing,
  Mono,
  PageTitle,
  Row,
  Section,
} from '#ui/screens/settings/sections/settings-rows';
import { keyName, PROVIDER_NAMES } from '#ui/screens/settings/settings-logic';
import type { KeyProvider, ModelKey } from '#ui/screens/settings/types';

const BRAND = { anthropic: ClaudeIcon, openai: ChatGptIcon } as const satisfies Record<
  KeyProvider,
  typeof ClaudeIcon
>;

const State = ({ modelKey }: { modelKey: ModelKey }) => {
  switch (modelKey.state) {
    case 'active':
      return (
        <span className="flex items-center gap-1.5 text-body whitespace-nowrap text-ink">
          <StatusIcon state="succeeded" />
          {modelKey.checked === undefined ? 'Works' : `Works · checked ${modelKey.checked}`}
        </span>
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

const helpOf = (modelKey: ModelKey): string =>
  [
    modelKey.kind === 'api_key' ? 'API key' : 'Subscription',
    ...(modelKey.mine ? [] : [modelKey.owner]),
    modelKey.lent ? 'lent to teammates' : 'not lent',
  ].join(' · ');

const KeyRow = ({
  modelKey,
  onTest,
  onRemove,
}: {
  modelKey: ModelKey;
  onTest: (keyId: string) => Promise<void>;
  onRemove: (keyId: string) => void;
}) => {
  const [testing, setTesting] = useState(false);
  const name = keyName(modelKey);
  return (
    <>
      <Row
        lead={
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-panel text-ink inset-ring-[0.5px] inset-ring-rule">
            <Icon icon={BRAND[modelKey.provider]} size={16} />
          </span>
        }
        label={PROVIDER_NAMES[modelKey.provider]}
        help={helpOf(modelKey)}
      >
        <State modelKey={modelKey} />
        {modelKey.mine ? (
          <>
            <Button
              busy={testing}
              aria-label={`${modelKey.state === 'broken' ? 'Test again' : 'Test'}: ${name}`}
              onClick={() => {
                setTesting(true);
                onTest(modelKey.id).then(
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
              {modelKey.state === 'broken' ? 'Test again' : 'Test'}
            </Button>
            <Button
              aria-label={`Remove: ${name}`}
              onClick={() => {
                onRemove(modelKey.id);
              }}
            >
              Remove
            </Button>
          </>
        ) : null}
      </Row>
      {modelKey.state === 'broken' ? (
        <Notice tone="bad" className="-mt-1.5 ps-4 pe-3 pb-3 text-[12.5px] leading-[18px]">
          {`${PROVIDER_NAMES[modelKey.provider]} refused this key at its last check. Runs do not use it. Test it again, or remove it and add a fresh one.`}
        </Notice>
      ) : null}
    </>
  );
};

export type KeysSectionProps = {
  /** Left out when they did not load. */
  keys: readonly ModelKey[] | undefined;
  editing: Editing;
  onTest: (keyId: string) => Promise<void>;
  onRemove: (keyId: string) => void;
  onAdd: () => void;
  onRetry: () => void;
};

const AddButton = ({ onAdd }: { onAdd: () => void }) => (
  <Button startIcon={<Icon icon={Add01Icon} size={14} />} onClick={onAdd}>
    Add a model key
  </Button>
);

/** Model keys that agent runs call: each member's own, every member's for an Admin. */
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
      Your Anthropic and OpenAI keys for agent runs. A key is checked with one small model call
      before it is kept, and is never shown again. Only its owner can test or remove a key. Same as{' '}
      <Mono>edgar credentials add</Mono>.
    </PageTitle>
    <Section title="Keys">
      {keys === undefined ? (
        <StatePage
          size="section"
          className="pt-6"
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="Keys didn’t load"
          action={<Button onClick={onRetry}>Try again</Button>}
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
          Add an Anthropic or OpenAI key so agent runs can call a model. Lend it, and teammates’
          runs can use it too.
        </StatePage>
      ) : null}
      {keys?.map((modelKey) => (
        <KeyRow key={modelKey.id} modelKey={modelKey} onTest={onTest} onRemove={onRemove} />
      ))}
    </Section>
    {keys === undefined || keys.length === 0 ? null : (
      <div className="mt-3 flex justify-end">
        <AddButton onAdd={onAdd} />
      </div>
    )}
  </>
);
