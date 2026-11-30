import type { ErrorCatalog } from '@edgar/core';

/** Every failure the email extension returns, by code. */
export const errors = {
  error_email_unauthenticated: {
    kind: 'unauthenticated',
    description: 'SendGrid refused the API key for #{operation}.',
    fix: 'Set SENDGRID_API_KEY to a SendGrid API key that is still active; it starts with SG.',
  },
  error_email_denied: {
    kind: 'denied',
    description: 'SendGrid does not let the API key run #{operation}.',
    fix: 'Verify the sender in EDGAR_EMAIL_FROM in SendGrid, and give the API key the Mail Send permission.',
  },
  error_email_invalid: {
    kind: 'invalid',
    description: 'SendGrid refused #{operation} as invalid.',
    fix: 'Check the addresses in to and EDGAR_EMAIL_FROM; otherwise report it with the logged cause.',
  },
  error_email_rate_limited: {
    kind: 'rate_limited',
    description: 'SendGrid rate limited #{operation}.',
    fix: 'Wait; Edgar tries again on its own.',
  },
  error_email_unavailable: {
    kind: 'unavailable',
    description: 'SendGrid did not answer #{operation}.',
    fix: 'Wait and let Edgar try again; check the SendGrid status page if it lasts.',
  },
  error_email_redirected: {
    kind: 'rejected',
    description: 'SendGrid answered #{operation} with a redirect, which Edgar never follows.',
    fix: 'Check that no proxy between Edgar and api.sendgrid.com redirects calls.',
  },
  error_email_fetch_refused: {
    kind: 'internal',
    description: 'Edgar refused to send #{operation}: its URL is not a declared https host.',
    fix: 'Report it with the URL in the logged cause; the extension called a host it does not declare.',
  },
  error_email_bad_answer: {
    kind: 'internal',
    description: 'SendGrid answered #{operation} with a body Edgar cannot read.',
    fix: 'Report it with the logged cause; the SendGrid API may have changed.',
  },
  error_email_unexpected: {
    kind: 'internal',
    description:
      'SendGrid answered #{operation} with status #{status}, which Edgar does not classify.',
    fix: 'Report it with the logged cause so the mapping table can learn it.',
  },
  error_email_send_unrecorded: {
    kind: 'unavailable',
    description:
      'SendGrid may have sent a mail, and Edgar could not record it, so it does not send the mail again.',
    fix: 'Check that edgard can reach its database. If the mail did not arrive, the notice is lost; its run page still shows what it said.',
  },
  error_email_state_unreadable: {
    kind: 'unavailable',
    description: 'Edgar could not read which notices the email mount already sent.',
    fix: 'Check that edgard can reach its database; Edgar tries again on its own.',
  },
} as const satisfies ErrorCatalog;
