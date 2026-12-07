import type { Forge } from '@edgar/core';
import { repositoryOf } from '../client/rest';
import { credentialOf } from '../client/token';
import { checks, log, rerun } from './checks';
import { closedCache, closedPulls, keptContains, patches } from './closed';
import { comments, requestReview } from './comments';
import { openPulls } from './open';
import { commit } from './commit';
import { evidence } from './evidence';
import { contains, hasCommit } from './compare';
import { fileText } from './contents';
import { close, editBody, findPull, label, openDraft, pull, ready, toDraft } from './pulls';
import { branch, branchProtected, head, repositoryPrivate } from './refs';
import { dismissReview, replyNote, review } from './reviews';
import { replyNotes } from './threads';
import { commitOf } from './tree';
import type { GithubForgeContext } from './request';

/**
 * Builds the GitHub forge: git's sign-in to github.com for private clones, with the forge's own token, whether a repository is private and which repository an issue, a pull request or an alert lives in, branches, commits, draft pull requests, their labels and body, closing one, the pull requests merged or closed lately and those still open, with each one's patches, kept a minute and until a list sees another head, whether one commit holds another, kept for good, the text of a file on a repository's default branch, a request for Edgar's review by its label and one comment, reviews with line notes and replies in a note's thread, alone or as one review that resolves their threads, the withdrawal of Edgar's own request for changes, checks, what a check reports and what CI reported on a commit with the end of its test jobs' logs, every name checked before a request.
 * @param context The token and the host's fetcher.
 * @returns The forge.
 */
export function githubForge(context: GithubForgeContext): Forge {
  const cache = closedCache();
  return {
    configuration: ['.github/**', 'CODEOWNERS', '**/CODEOWNERS'],
    git: {
      host: 'github.com',
      username: 'x-access-token',
      token: () => credentialOf(context).current(),
    },
    head: (repository, name, signal) => head(context, repository, name, signal),
    branch: (repository, name, sha, signal) => branch(context, repository, name, sha, signal),
    commit: (request, signal) => commit(context, request, signal),
    pull: (repository, number, signal) => pull(context, repository, number, signal),
    comments: (repository, number, since, signal) =>
      comments(context, repository, number, since, signal),
    closedPulls: (request, signal) => closedPulls(context, cache, request, signal),
    openPulls: (repository, signal) => openPulls(context, cache, repository, signal),
    patches: (repository, number, signal) => patches(context, cache, repository, number, signal),
    findPull: (repository, name, signal) => findPull(context, repository, name, signal),
    openDraft: (request, signal) => openDraft(context, request, signal),
    checks: (repository, sha, signal) => checks(context, repository, sha, signal),
    rerun: (repository, check, signal) => rerun(context, repository, check, signal),
    log: (repository, check, signal) => log(context, repository, check, signal),
    evidence: (repository, sha, signal) => evidence(context, repository, sha, signal),
    commitOf: (repository, sha, signal) => commitOf(context, repository, sha, signal),
    branchProtected: (repository, name, signal) =>
      branchProtected(context, repository, name, signal),
    repositoryPrivate: (repository, signal) => repositoryPrivate(context, repository, signal),
    repositoryOf,
    contains: (repository, ancestor, sha, signal) =>
      keptContains(cache, `${repository}:${ancestor}:${sha}`, () =>
        contains(context, repository, ancestor, sha, signal),
      ),
    hasCommit: (repository, sha, signal) => hasCommit(context, repository, sha, signal),
    ready: (repository, number, signal) => ready(context, repository, number, signal),
    toDraft: (repository, number, signal) => toDraft(context, repository, number, signal),
    close: (repository, number, signal) => close(context, repository, number, signal),
    fileText: (repository, path, signal) => fileText(context, repository, path, signal),
    editBody: (edit, signal) => editBody(context, edit, signal),
    review: (request, signal) => review(context, request, signal),
    replyNote: (reply, signal) => replyNote(context, reply, signal),
    replyNotes: (batch, signal) => replyNotes(context, batch, signal),
    dismissReview: (dismissal, signal) => dismissReview(context, dismissal, signal),
    label: (repository, number, labels, signal) =>
      label(context, repository, number, labels, signal),
    requestReview: (repository, number, operation, signal) =>
      requestReview(context, repository, number, operation, signal),
  };
}
