export type CodeLanguage = 'toml' | 'markdown' | 'plain';

export type TokenTone = 'comment' | 'heading' | 'string';

export type CodeToken = { readonly text: string; readonly tone?: TokenTone | undefined };

const strings = (text: string): CodeToken[] =>
  text
    .split(/("[^"]*"?)/)
    .filter((part) => part !== '')
    .map((part) => (part.startsWith('"') ? { text: part, tone: 'string' } : { text: part }));

/** Splits one line into coloured runs: comments and section headers whole, strings inside. */
export const codeTokens = (line: string, language: CodeLanguage): readonly CodeToken[] => {
  if (line === '') return [];
  const lead = line.trimStart();
  switch (language) {
    case 'toml':
      if (lead.startsWith('#')) return [{ text: line, tone: 'comment' }];
      if (lead.startsWith('[')) return [{ text: line, tone: 'heading' }];
      return strings(line);
    case 'markdown':
      return lead.startsWith('#') ? [{ text: line, tone: 'comment' }] : [{ text: line }];
    case 'plain':
      return [{ text: line }];
    default:
      language satisfies never;
      throw new Error('unreachable');
  }
};
