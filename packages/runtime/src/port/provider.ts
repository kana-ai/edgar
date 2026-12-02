import type { Embedder, Problem, Result } from '@edgar/core';
import type { CredentialKind } from '../proxy/credentials';
import type { BodySchema } from '../proxy/request';
import type { Usage } from './types';

/** The id of a model provider, which stored credentials, the API and the proxy name it by, such as `anthropic`. */
export type ProviderId = string;

/** A call a provider's clients may make through the proxy, always a POST: the schema its body must match, and whether its answer carries usage, which a token count does not. */
export interface ProviderCall {
  readonly body: BodySchema;
  readonly metered: boolean;
}

/** A credential a provider signs a request with: its value, its kind, and for a login the account it belongs to. */
export interface ProviderCredential {
  readonly value: string;
  readonly kind: CredentialKind;
  readonly account?: string | undefined;
}

/** A request the proxy admitted: the call's path, its query, its checked body and the client's headers, none of which is passed on unless the provider says so. */
export interface ProviderRequest {
  readonly call: string;
  readonly search: string;
  readonly body: string;
  readonly headers: Headers;
}

/** What a provider sends upstream: the URL, the headers it adds to content-type, accept and user-agent, with the credential's auth, and the body. */
export interface Outgoing {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** Reads one event or whole answer of a model provider into the usage counted so far; anything it does not recognise leaves the usage as it was. */
export type UsageFold = (usage: Usage, payload: unknown) => Usage;

/** The variables a model provider's credentials and clients use: the base URL and the API key a session's client reads, and the workspace variables that hold subscription tokens, each one token or a list separated by commas or newlines. */
export interface ProviderVariables {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly subscriptions: readonly string[];
}

/** How a provider limits its credentials: whether a limit holds per model, so a credential limited on one model still serves the others, and when a limited credential may be tried again, read from the provider's own reset headers, in milliseconds from now, or none when they name no time. */
export interface ProviderLimits {
  readonly perModel: boolean;
  readonly reset: (headers: Headers, now: number) => number | undefined;
}

/** A subscription credential kept as a renewable login: the token requests are signed with, the account it belongs to, the token a renewal spends, so a new one means another worker renewed it, every secret it holds, the text it is stored as, and when it should be renewed, in milliseconds, or none when it does not say. */
export interface Login {
  readonly accessToken: string;
  readonly account: string | undefined;
  readonly renewal: string;
  readonly secrets: readonly string[];
  readonly text: string;
  readonly renewBy: number | undefined;
}

/** How a provider reads and renews the logins its subscription credentials are kept as. */
export interface ProviderLogins {
  readonly read: (text: string) => Result<Login, Problem>;
  readonly renew: (
    upstream: (url: string, init: RequestInit) => Promise<Response>,
    login: Login,
    now: number,
  ) => Promise<Result<Login, Problem>>;
}

/** One question to a provider's judge: the prompt, the proxy token that signs the call, and the longest answer in tokens. */
interface JudgeQuestion {
  readonly prompt: string;
  readonly token: string;
  readonly maximumTokens: number;
}

/** How a provider judges a session's tool calls: its small and quick model, the call that asks it, whose path follows the proxy's base URL and is one of the provider's calls, and how to read the text of an answer, or none when the answer holds no text. */
export interface ProviderJudge {
  readonly model: string;
  readonly request: (question: JudgeQuestion) => {
    readonly path: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  };
  readonly read: (answer: unknown) => string | undefined;
}

/** A model provider the proxy reaches for the runtimes that use it: its id, its name as people write it, how a person's credential of each kind is named, its upstream host, the proxy path its calls arrive under, the base path its clients are given, its variables, how its answers report usage, the calls it allows, how it signs a request, the smallest call that tests a credential, or none when the credential is checked by reading it, how it limits credentials, when its subscriptions are renewable logins, how to read and renew them, and, when its models can judge tool calls, how to ask one. */
export interface ModelProvider {
  readonly id: ProviderId;
  readonly name: string;
  readonly labels: Readonly<Record<CredentialKind, string>>;
  /** The model ids its short model names stand for, such as `sonnet`; none when it has no short names. */
  readonly aliases?: ReadonlyMap<string, string>;
  readonly host: string;
  readonly prefix: string;
  readonly base: string;
  readonly variables: ProviderVariables;
  readonly usage: UsageFold;
  readonly calls: ReadonlyMap<string, ProviderCall>;
  readonly outgoing: (request: ProviderRequest, credential: ProviderCredential) => Outgoing;
  readonly probe: (credential: ProviderCredential) => Result<Outgoing | undefined, Problem>;
  readonly limits: ProviderLimits;
  readonly logins?: ProviderLogins;
  readonly judge?: ProviderJudge;
  /** Builds its text embedder from an API key and what sends a request; none when its models cannot embed. */
  readonly embedder?: (
    apiKey: string,
    send: (url: string, init: RequestInit) => Promise<Response>,
  ) => Embedder;
}

/**
 * Freezes a model provider, as a provider extension declares it for the runtimes that use it.
 * @param provider The provider.
 * @returns The frozen provider.
 */
export function defineProvider(provider: ModelProvider): ModelProvider {
  return Object.freeze({
    ...provider,
    calls: new Map(provider.calls),
    ...(provider.aliases === undefined ? {} : { aliases: new Map(provider.aliases) }),
    labels: Object.freeze({ ...provider.labels }),
    limits: Object.freeze({ ...provider.limits }),
    variables: Object.freeze({
      ...provider.variables,
      subscriptions: Object.freeze([...provider.variables.subscriptions]),
    }),
  });
}

/**
 * Turns an agent's model name into the model id a runtime's client sends, so the proxy's exact model check and the price lookup see the same name the call carries; the first provider that has the name wins.
 * @param model The agent's model, a short name or already an id.
 * @param providers The model providers of the mounted runtimes.
 * @returns The model id.
 */
export function modelOf(
  model: string,
  providers: readonly Pick<ModelProvider, 'aliases'>[],
): string {
  for (const { aliases } of providers) {
    const id = aliases?.get(model);
    if (id !== undefined) return id;
  }
  return model;
}
