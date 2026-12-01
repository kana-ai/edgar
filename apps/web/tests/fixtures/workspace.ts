import { Account } from '@edgar/contracts';

/** An operator with two runs waiting and three running, two of them in web-app. */
export const account = Account.parse({
  email: 'lena@example.com',
  name: null,
  role: 'operator',
  waitingOnYou: 2,
  running: 3,
  projects: [
    { name: 'reports-api', running: 1 },
    { name: 'web-app', running: 2 },
    { name: 'workers', running: 0 },
  ],
  screens: [],
});
