import {
  THIRD_PARTY_DOC_PATHS,
  unsendableFindings,
} from "@cairn/bridge/ClaudeGuards";

export const refusedPhrases = (text: string): ReadonlyArray<string> => [
  ...unsendableFindings(text),
  ...THIRD_PARTY_DOC_PATHS.filter(
    (docPath) =>
      text.includes(docPath) &&
      !THIRD_PARTY_DOC_PATHS.every((each) => text.includes(each))
  ),
];

export const isRefused = (...pieces: ReadonlyArray<string>): boolean =>
  pieces.some((piece) => refusedPhrases(piece).length > 0);
