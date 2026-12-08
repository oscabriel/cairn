export const replaceOrAppend = <A>(
  lines: ReadonlyArray<A>,
  matches: (line: A) => boolean,
  next: A
): ReadonlyArray<A> =>
  lines.some(matches)
    ? lines.map((line) => (matches(line) ? next : line))
    : [...lines, next];
