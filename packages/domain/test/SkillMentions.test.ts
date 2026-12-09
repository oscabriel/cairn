import { describe, expect, it } from "@effect/vitest";

import {
  isSkillMentionName,
  literalRanges,
  skillMentionsOf,
} from "../src/SkillMentions.ts";

const namesIn = (text: string) =>
  skillMentionsOf(text).map((mention) => mention.name);

const literalsIn = (text: string) =>
  literalRanges(text).map((range) => text.slice(range.start, range.end));

describe("a skill mention", () => {
  it("is a sigil and a skill name at a word boundary", () => {
    expect({
      plain: namesIn("$prune-roses then $sow:peas_2 now"),
      euro: namesIn("try €prune-roses"),
      start: skillMentionsOf("$water the beds"),
      glued: namesIn("a$water or $water. or ($water)"),
    }).toStrictEqual({
      plain: ["prune-roses", "sow:peas_2"],
      euro: ["prune-roses"],
      start: [{ name: "water", start: 0, end: 6 }],
      glued: [],
    });
  });

  it("is never a currency amount", () => {
    expect({
      amounts: namesIn("$100 $5k $2M $1e6 $1_000 $3.50"),
      names: ["100", "5k", "1e6", "x1", "1password", "-x"].map(
        isSkillMentionName
      ),
    }).toStrictEqual({
      amounts: [],
      names: [false, false, false, true, true, false],
    });
  });

  it("is never inside code or math", () => {
    expect({
      code: namesIn("run `$water` and ``a ` $water`` here"),
      fence: namesIn("```sh\necho $water\n```\n$prune"),
      openFence: namesIn("~~~\n$water"),
      math: namesIn("where $$\n$water\n$$ then \\($water\\) and $water$"),
      afterPrice: namesIn("pay $5 for $water$ or \\($prune\\)"),
      spaced: namesIn("use $water and $prune today"),
    }).toStrictEqual({
      code: [],
      fence: ["prune"],
      openFence: [],
      math: [],
      afterPrice: [],
      spaced: ["water", "prune"],
    });
  });
});

describe("literal ranges", () => {
  it("cover code spans, fences and math, and skip what is escaped or unclosed", () => {
    expect({
      spans: literalsIn("a `b` c ``d ` e`` f"),
      math: literalsIn("$x^2$ costs \\$5 and $$z$$"),
      prices: literalsIn("$5 or $6 or $7"),
      priceThenMath: literalsIn("pay $5 for $x$ seeds"),
      glued: literalsIn("notes/\\[draft\\] and \\[x\\]"),
      blankLine: literalsIn("$$x\n\ny$$"),
      unclosed: literalsIn("an `open span and $open math"),
      fence: literalsIn("before\n```\ncode $x$\n```\nafter $y$"),
    }).toStrictEqual({
      spans: ["`b`", "``d ` e``"],
      math: ["$x^2$", "$$z$$"],
      prices: [],
      priceThenMath: ["$x$"],
      glued: ["\\[x\\]"],
      blankLine: [],
      unclosed: [],
      fence: ["```\ncode $x$\n```", "$y$"],
    });
  });
});
