# @edgar/extension-google-iap

Signs in every request to `edgard` when it runs behind Google Cloud's Identity-Aware Proxy (IAP). It checks the signed assertion IAP adds to each request, so the browser, the command line and MCP sign in the same way.

```ts
import { googleIap } from '@edgar/extension-google-iap';

googleIap({ domains: ['example.com'] });
```

Full guide: [docs/guides/google-iap.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/google-iap.md)
