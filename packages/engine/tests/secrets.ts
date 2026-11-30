/**
 * Builds fake secrets of every shape a delivery redacts, joined from parts so no real or scannable key is written down.
 * @param credential A credential value of no known shape, as the process holds one.
 * @returns Each shape's name and its fake value.
 */
export function fakeSecrets(credential: string): readonly (readonly [string, string])[] {
  return [
    ['github classic', ['gh', 'p_', 'a'.repeat(36)].join('')],
    ['github oauth', ['gh', 'o_', 'b'.repeat(36)].join('')],
    ['github fine-grained', ['github', '_pat_', 'c'.repeat(30)].join('')],
    ['slack', ['xo', 'xb-', '1'.repeat(12), '-abcdef'].join('')],
    ['anthropic', ['sk', '-ant-', 'd'.repeat(30)].join('')],
    ['openai', ['sk', '-proj-', 'e'.repeat(30)].join('')],
    ['aws', ['AK', 'IA', 'F'.repeat(16)].join('')],
    [
      'private key',
      ['-----BEGIN ', 'PRIVATE KEY-----', 'g'.repeat(40), '-----END ', 'PRIVATE KEY-----'].join(''),
    ],
    ['bearer', ['Bearer ', 'h'.repeat(24)].join('')],
    ['url password', ['postgres://edgar:', 'i'.repeat(12), '@db.example.com/edgar'].join('')],
    ['credential value', credential],
  ];
}
