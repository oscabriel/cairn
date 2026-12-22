const PLAIN = /^[\w@%+=:,./-]+$/u;

const quoted = (word: string): string =>
  PLAIN.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`;

export const commandText = (argv: ReadonlyArray<string>): string =>
  argv.map(quoted).join(" ");
