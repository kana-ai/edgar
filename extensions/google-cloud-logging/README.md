# @edgar/extension-google-cloud-logging

Reads the log entries of one Google Cloud project with a service account key. An agent can read recent entries as evidence while it works, and serious entries become incidents, one work item per kind of error. Its read-only tool `search` lets an agent search the project's logs for a text over the last 7 days. It also exports `tokenSource`, so another extension can reuse the same service account sign-in for a different Google API.

```ts
import { googleCloudLogging } from '@edgar/extension-google-cloud-logging';

googleCloudLogging({ projectId: 'acme-production' });
```

Full guide: [docs/guides/google-cloud-logging.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/google-cloud-logging.md)
