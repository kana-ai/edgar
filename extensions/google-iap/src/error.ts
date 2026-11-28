import type { ErrorCatalog } from '@edgar/core';

/** Every failure the google-iap extension returns, by code; a person sees only a generic refusal, the log sees these. */
export const errors = {
  error_iap_assertion_missing: {
    kind: 'unauthenticated',
    description: 'The request carries no IAP assertion header.',
    fix: 'Reach Edgar through its IAP load balancer, never straight at the machine.',
  },
  error_iap_assertion_malformed: {
    kind: 'unauthenticated',
    description: 'The IAP assertion is not a well-formed signed token: #{reason}.',
    fix: 'Reach Edgar through its IAP load balancer, which signs the assertion.',
  },
  error_iap_algorithm_refused: {
    kind: 'unauthenticated',
    description: 'The IAP assertion is signed with #{algorithm}; only ES256 is accepted.',
    fix: 'Reach Edgar through its IAP load balancer, which signs with ES256.',
  },
  error_iap_key_unknown: {
    kind: 'unauthenticated',
    description: 'No IAP public key has the id the assertion names.',
    fix: 'Reach Edgar through its IAP load balancer; a forged or very old assertion names no current key.',
  },
  error_iap_signature_invalid: {
    kind: 'unauthenticated',
    description: 'The IAP assertion signature does not match its key.',
    fix: 'Reach Edgar through its IAP load balancer, which signs the assertion.',
  },
  error_iap_issuer_refused: {
    kind: 'unauthenticated',
    description: 'The IAP assertion was not issued by IAP.',
    fix: 'Reach Edgar through its IAP load balancer.',
  },
  error_iap_audience_refused: {
    kind: 'unauthenticated',
    description: 'The IAP assertion was issued for another backend service.',
    fix: 'Set GOOGLE_IAP_AUDIENCE to the backend service of the load balancer in front of Edgar.',
  },
  error_iap_expired: {
    kind: 'unauthenticated',
    description: 'The IAP assertion has expired.',
    fix: 'Send the request again; IAP signs a fresh assertion for each request.',
  },
  error_iap_issued_in_future: {
    kind: 'unauthenticated',
    description: 'The IAP assertion is dated in the future.',
    fix: "Check the machine's clock is synchronised.",
  },
  error_iap_external_identity: {
    kind: 'unauthenticated',
    description: 'The assertion carries an external identity, not a Google account.',
    fix: 'Sign in with a Google account of an allowed domain; external identities are not accepted.',
  },
  error_iap_domain_refused: {
    kind: 'unauthenticated',
    description: 'The signed-in account is not in an allowed domain.',
    fix: 'Sign in with an account of an allowed domain, or add its domain to googleIap({ domains }).',
  },
  error_iap_keys_unavailable: {
    kind: 'unavailable',
    description: 'The IAP public keys could not be fetched: #{reason}.',
    fix: 'Check the machine can reach the IAP key endpoint over https, then try again.',
  },
} as const satisfies ErrorCatalog;
