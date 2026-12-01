# @edgar/extension-google-cloud-secret-manager

Gives the workspace its secret store from Google Cloud Secret Manager. When one mount provides a secret store, EDGAR reads named secrets from it, by their full resource names, instead of from the host's environment.

```ts
import { googleCloudSecretManager } from '@edgar/extension-google-cloud-secret-manager';

googleCloudSecretManager();
```

Full guide: [docs/guides/google-cloud-secret-manager.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/google-cloud-secret-manager.md)
