import { describe, expect, test } from 'bun:test';
import { Buffer } from 'node:buffer';
import { scramVerifier } from '../../src/postgres/scram';

describe('scramVerifier', () => {
  test('matches the RFC 7677 vector for "pencil"', async () => {
    const salt = new Uint8Array(Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'));
    expect(await scramVerifier('pencil', salt)).toBe(
      'SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=',
    );
  });
});
