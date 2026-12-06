import { Option } from "effect";

const bare = (line: string) => line.trim().replace(/[*_`]+$/u, "");

const NUMBERED = /^\d+[.)]\s/u;

const ITEM_OR_INDENTED = /^\s*\d+[.)]\s|^\s{2,}\S/u;

const DECISION_WORDS = /decision|option|choose|choice|pick/iu;

const LETTERED = /^\s*\d+[.)]\s.*\(a\)/mu;

export const needsDecision = (text: string): boolean => {
  const lines = text.trim().split("\n");
  const last = bare(lines.at(-1) ?? "");

  if (last.endsWith("?")) {
    return true;
  }

  if (!NUMBERED.test(last)) {
    return false;
  }

  const lead = Option.fromUndefinedOr(
    lines.findLast((line) => line.trim() !== "" && !ITEM_OR_INDENTED.test(line))
  );

  return Option.match(lead, {
    onNone: () => true,
    onSome: (found) =>
      !bare(found).endsWith(":") ||
      DECISION_WORDS.test(found) ||
      LETTERED.test(text),
  });
};

const NUMBERED_ITEM = /^(?<number>\d+)[.)]\s+(?<label>\S.*)$/u;

export const decisionOptions = (text: string): ReadonlyArray<string> => {
  const items: Array<{ readonly number: number; readonly label: string }> = [];

  for (const line of text.trim().split("\n").toReversed()) {
    const item = NUMBERED_ITEM.exec(line.trimEnd());

    if (item === null) {
      break;
    }

    const number = item.groups?.number ?? "";

    items.unshift({
      number: Number(number),
      label: bare(item.groups?.label ?? ""),
    });

    if (number === "1") {
      break;
    }
  }

  const inOrder = items.every((item, index) => item.number === index + 1);

  return items.length >= 2 && inOrder ? items.map((item) => item.label) : [];
};
