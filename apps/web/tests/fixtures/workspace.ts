import { Account } from '@edgar/contracts';

/** An operator with two runs waiting. */
export const account = Account.parse({
  email: 'lena@example.com',
  role: 'operator',
  waitingOnYou: 2,
});
