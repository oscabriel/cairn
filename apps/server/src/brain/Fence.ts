const ROLE_LABEL =
  /^[ \t>*_#`~+-]*(?:user|human|assistant|system|developer|tool(?:[ \t]+(?:result|output|call))?)[ \t]*(?:\([^)\n]*\))?[ \t*_`]*:[ \t*_`]*/gimu;

const tagPattern = (tags: ReadonlyArray<string>): RegExp =>
  new RegExp(`</?[ \\t]*(?:${tags.join("|")})\\b[^>]*>`, "giu");

export const fencedText = (
  text: string,
  tags: ReadonlyArray<string>
): string => {
  const fenceTag = tagPattern(tags);

  const cleanOnce = (from: string): string =>
    from.replaceAll(fenceTag, "").replaceAll(ROLE_LABEL, "");

  let current = text;
  let next = cleanOnce(current);

  while (next !== current) {
    current = next;
    next = cleanOnce(current);
  }

  return current
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
};
