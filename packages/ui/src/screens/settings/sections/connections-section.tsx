import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { Add01Icon, Icon } from '#ui/icon/index';
import { usePaged } from '#ui/navigation/index';
import { CommandWell } from '#ui/screens/config-edit/index';
import { Figure } from '#ui/screens/figures/index';
import { type Editing, PageTitle, Row, Section } from '#ui/screens/settings/sections/settings-rows';
import type { AccessToken, ConnectionsData } from '#ui/screens/settings/types';

/**
 * Says what a token may do, when it was made and when it was last used.
 * @param token The token.
 * @returns The row's help: "Read only · made 10:02 · last used 14:03".
 */
const tokenHelpOf = (token: AccessToken): string =>
  [
    token.access === 'read' ? 'Read only' : 'Acts with your roles',
    `made ${token.created}`,
    token.lastUsed === undefined ? 'never used' : `last used ${token.lastUsed}`,
  ].join(' · ');

const MakeButton = ({ onMake }: { onMake: () => void }) => (
  <Button variant="primary" startIcon={<Icon icon={Add01Icon} size={14} />} onClick={onMake}>
    Make a token
  </Button>
);

const TokenList = ({
  tokens,
  onRevoke,
}: {
  tokens: readonly AccessToken[];
  onRevoke: (tokenId: string) => void;
}) => {
  const [shown, pager] = usePaged(
    tokens,
    tokens.length === 1 ? 'token' : 'tokens',
    'ps-0 pe-0',
    'Pages of tokens',
  );
  return (
    <>
      {shown.map((token) => (
        <Row key={token.id} label={token.name} help={tokenHelpOf(token)}>
          <Button
            variant="quiet"
            aria-label={`Revoke: ${token.name}`}
            onClick={() => {
              onRevoke(token.id);
            }}
          >
            Revoke
          </Button>
        </Row>
      ))}
      {pager}
    </>
  );
};

export type ConnectionsSectionProps = {
  /** Your tokens and connected apps; left out when they did not load. */
  data: ConnectionsData | undefined;
  editing: Editing;
  onMake: () => void;
  onRevoke: (tokenId: string) => void;
  onRetry: () => void;
  onCopy: (text: string) => void;
};

/** The server address MCP clients connect to, and your personal access tokens and connected apps, for every member: each calls EDGAR's tools on /mcp as you, read only or with your roles. */
export const ConnectionsSection = ({
  data,
  editing,
  onMake,
  onRevoke,
  onRetry,
  onCopy,
}: ConnectionsSectionProps) => {
  const tokens = data?.tokens;
  const some = tokens !== undefined && tokens.length > 0;
  return (
    <>
      <PageTitle title="Connections" editing={{ ...editing, readOnly: false }}>
        Connect any MCP client to EDGAR’s tools with the server address alone: a client that
        supports OAuth signs you in here and asks you to allow it. For a client without OAuth, make
        a personal access token. Either works only on /mcp, as you, and never does more than your
        role allows.
      </PageTitle>
      {data === undefined ? null : (
        <Section title="Server address">
          {data.address === null ? (
            <p className="m-0 text-body text-muted">
              Use the address people reach EDGAR at, followed by /mcp.
            </p>
          ) : (
            <CommandWell
              heading="Server address"
              lines={[{ text: data.address }]}
              onCopy={onCopy}
            />
          )}
        </Section>
      )}
      <Section
        title="Your tokens and apps"
        description={
          some
            ? 'EDGAR shows a token once, when you make it. An app you connected shows by its name.'
            : undefined
        }
        action={some ? <MakeButton onMake={onMake} /> : undefined}
      >
        {tokens === undefined ? (
          <StatePage
            size="section"
            className="pt-6"
            figure={<Figure name="plug" label="A plug pulled from its socket" />}
            title="Tokens didn’t load"
            action={<Button onClick={onRetry}>Retry</Button>}
          >
            The server didn’t answer. Nothing was changed.
          </StatePage>
        ) : null}
        {tokens?.length === 0 ? (
          <StatePage
            size="section"
            className="pt-6"
            figure={<Figure name="plug" label="A plug beside its socket" />}
            title="No tokens yet"
            action={<MakeButton onMake={onMake} />}
          >
            Make a read-only token to let an MCP client read your runs, or one that acts with your
            roles to also retry and stop them. Answers and approvals stay yours to give.
          </StatePage>
        ) : null}
        {some ? <TokenList tokens={tokens} onRevoke={onRevoke} /> : null}
      </Section>
    </>
  );
};
