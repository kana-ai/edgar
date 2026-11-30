import { describe, expect, test } from 'bun:test';
import { workspaceSecrets } from '@edgar/core';
import { googleCloudSecretManager } from '../src/index';

describe('googleCloudSecretManager', () => {
  test('mounts with no options and reaches only the token and Secret Manager hosts', () => {
    const { definition } = googleCloudSecretManager;
    expect(definition.name).toBe('google-cloud-secret-manager');
    expect(definition.options.safeParse(undefined).success).toBe(true);
    expect(definition.options.safeParse({ projectId: 'acme-edgar' }).success).toBe(false);
    expect(definition.hosts).toEqual(['oauth2.googleapis.com', 'secretmanager.googleapis.com']);
  });

  test('needs the service account key as a secret', () => {
    const { environment } = googleCloudSecretManager.definition;
    expect(environment.safeParse({}).success).toBe(false);
    const parsed = environment.safeParse({ GOOGLE_APPLICATION_CREDENTIALS_JSON: '{"type":"x"}' });
    expect(parsed.success && JSON.stringify(parsed.data)).toBe(
      '{"GOOGLE_APPLICATION_CREDENTIALS_JSON":"[secret]"}',
    );
  });

  test('is the workspace store when it is the one mount with secrets', () => {
    const environment = { GOOGLE_APPLICATION_CREDENTIALS_JSON: '{"type":"service_account"}' };
    const fetch = async () => new Response(null);
    const picked = workspaceSecrets([googleCloudSecretManager()], { environment, fetch });
    expect(picked.ok ? [picked.value.store.provider, picked.value.mount] : picked.error).toEqual([
      'google-cloud-secret-manager',
      'google-cloud-secret-manager',
    ]);
  });
});
