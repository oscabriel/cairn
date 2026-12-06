const DISPLAY_TEXT_LIMIT = 4096;

export const publicText = (text: string): string => {
  const line = text.replaceAll(/\s*\n\s*/gu, " ").trim();

  return line.length <= DISPLAY_TEXT_LIMIT
    ? line
    : `${line.slice(0, DISPLAY_TEXT_LIMIT - 1)}…`;
};
