/** Splits copy on backticks: "Same as `edgar doctor`" → plain, then code. */
export const splitCode = (text: string): readonly { code: boolean; text: string }[] =>
  text
    .split('`')
    .map((part, i) => ({ code: i % 2 === 1, text: part }))
    .filter((part) => part.text !== '');

/** Copy with its `code` parts in the mono face, as the CLI writes them. */
export const CodeText = ({ text }: { text: string }) =>
  splitCode(text).map((part, i) =>
    part.code ? (
      /* The parts are a fixed split of one string; their order is their identity. */
      <code key={i} className="font-mono text-[11.5px]">
        {part.text}
      </code>
    ) : (
      part.text
    ),
  );
