import "katex/dist/katex.min.css";
import { Option } from "effect";
import { renderToString } from "katex";

import { recentCache } from "./RecentCache.ts";

export const TYPESET_CACHE_LIMIT = 1000;

const typesetCache = recentCache<Option.Option<string>>(TYPESET_CACHE_LIMIT);

const renderTex = Option.liftThrowable((tex: string, display: boolean) =>
  renderToString(tex, {
    displayMode: display,
    output: "htmlAndMathml",
    throwOnError: true,
    trust: false,
    strict: "ignore",
    maxSize: 20,
    maxExpand: 1000,
  })
);

export const typesetMath = (
  tex: string,
  display: boolean
): Option.Option<string> =>
  typesetCache.get(`${display ? "display" : "inline"}:${tex}`, () =>
    renderTex(tex, display)
  );

export const typesetCacheSize = (): number => typesetCache.size();
