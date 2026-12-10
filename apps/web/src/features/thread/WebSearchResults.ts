import { Array as Arr, Option, Predicate, Schema } from "effect";

import { recentCache } from "./RecentCache.ts";

export interface WebResult {
  readonly url: string;
  readonly host: string;
  readonly title: Option.Option<string>;
  readonly snippet: Option.Option<string>;
}

export interface WebSearch {
  readonly queries: ReadonlyArray<string>;
  readonly results: ReadonlyArray<WebResult>;
}

const isJsonArray = (
  value: Schema.Json | undefined
): value is Schema.JsonArray => Arr.isArray(value);

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && !isJsonArray(value);

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json));

const WEB_SEARCH_TOOLS: ReadonlySet<string> = new Set([
  "websearch",
  "web_search",
]);

const EXECUTOR_CALL_TOOL = "executor_call";

const SEARCH_PATH = /search/iu;

const URL_KEYS: ReadonlyArray<string> = ["url", "link", "href"];

const TITLE_KEYS: ReadonlyArray<string> = ["title", "name"];

const SNIPPET_KEYS: ReadonlyArray<string> = [
  "snippet",
  "description",
  "summary",
  "highlights",
  "content",
  "text",
];

const QUERY_KEYS: ReadonlySet<string> = new Set([
  "query",
  "q",
  "search_query",
  "queries",
]);

export const SNIPPET_LIMIT = 280;

const WALK_DEPTH = 10;

const RESULTS_CACHE_LIMIT = 100;

const QUERY_LINE = /^Web search results for query: "(?<query>.*)"\s*$/gmu;

const LINKS_LINE = /^Links: (?<links>\[.*\])\s*$/gmu;

const parseUrl = Option.liftThrowable((raw: string) => new URL(raw));

const webUrl = (raw: string): Option.Option<URL> =>
  Option.filter(
    parseUrl(raw.trim()),
    (url) => url.protocol === "https:" || url.protocol === "http:"
  );

const hostOf = (url: URL): string => url.hostname.replace(/^www\./u, "");

const squeezed = (text: string): string => text.replaceAll(/\s+/gu, " ").trim();

const clipped = (text: string): string =>
  text.length > SNIPPET_LIMIT ? `${text.slice(0, SNIPPET_LIMIT - 1)}…` : text;

const textOf = (value: Schema.Json | undefined): Option.Option<string> => {
  if (Predicate.isString(value)) {
    const text = squeezed(value);

    return text === "" ? Option.none() : Option.some(text);
  }

  if (isJsonArray(value)) {
    const text = squeezed(value.filter(Predicate.isString).join(" "));

    return text === "" ? Option.none() : Option.some(text);
  }

  return Option.none();
};

const firstText = (
  record: Schema.JsonObject,
  keys: ReadonlyArray<string>
): Option.Option<string> =>
  Option.firstSomeOf(keys.map((key) => textOf(record[key])));

const resultOf = (
  record: Schema.JsonObject,
  titled: boolean
): Option.Option<WebResult> => {
  const url = Option.firstSomeOf(
    URL_KEYS.map((key) => {
      const value = record[key];

      return Predicate.isString(value) ? webUrl(value) : Option.none();
    })
  );
  const title = firstText(record, TITLE_KEYS);

  if (Option.isNone(url) || (titled && Option.isNone(title))) {
    return Option.none();
  }

  return Option.some({
    url: url.value.href,
    host: hostOf(url.value),
    title,
    snippet: Option.map(firstText(record, SNIPPET_KEYS), clipped),
  });
};

const collectResults = (
  value: Schema.Json,
  depth: number,
  found: Array<WebResult>
): void => {
  if (depth > WALK_DEPTH) {
    return;
  }

  if (Predicate.isString(value)) {
    const trimmed = value.trim();

    const parsed =
      trimmed.startsWith("{") || trimmed.startsWith("[")
        ? decodeJson(trimmed)
        : Option.none();

    if (Option.isSome(parsed)) {
      collectResults(parsed.value, depth + 1, found);
    }

    return;
  }

  if (isJsonArray(value)) {
    for (const element of value) {
      const result = isJsonObject(element)
        ? resultOf(element, true)
        : Option.none();

      if (Option.isSome(result)) {
        found.push(result.value);
      } else {
        collectResults(element, depth + 1, found);
      }
    }

    return;
  }

  if (isJsonObject(value)) {
    for (const nested of Object.values(value)) {
      collectResults(nested, depth + 1, found);
    }
  }
};

const distinct = (
  results: ReadonlyArray<WebResult>
): ReadonlyArray<WebResult> => {
  const seen = new Set<string>();

  return results.filter((result) => {
    if (seen.has(result.url)) {
      return false;
    }

    seen.add(result.url);

    return true;
  });
};

interface ParsedOutput {
  readonly queries: ReadonlyArray<string>;
  readonly results: ReadonlyArray<WebResult>;
  readonly listedNothing: boolean;
}

const linkedOutput = (output: string): Option.Option<ParsedOutput> => {
  const lists = [...output.matchAll(LINKS_LINE)].flatMap((found) =>
    Option.toArray(decodeJson(found.groups?.links ?? ""))
  );

  if (lists.length === 0) {
    return Option.none();
  }

  const results = lists.flatMap((list) =>
    isJsonArray(list)
      ? list.flatMap((entry) =>
          isJsonObject(entry) ? Option.toArray(resultOf(entry, false)) : []
        )
      : []
  );

  return Option.some({
    queries: [...output.matchAll(QUERY_LINE)].flatMap((found) =>
      Option.toArray(textOf(found.groups?.query))
    ),
    results: distinct(results),
    listedNothing: lists.every(
      (list) => isJsonArray(list) && list.length === 0
    ),
  });
};

const jsonOutput = (output: string): ParsedOutput => {
  const found: Array<WebResult> = [];

  collectResults(output, 0, found);

  return { queries: [], results: distinct(found), listedNothing: false };
};

const parsedCache = recentCache<ParsedOutput>(RESULTS_CACHE_LIMIT);

const parseOutput = (output: string): ParsedOutput =>
  parsedCache.get(output, () =>
    Option.getOrElse(linkedOutput(output), () => jsonOutput(output))
  );

const collectQueries = (
  value: Schema.Json,
  depth: number,
  found: Array<string>
): void => {
  if (depth > WALK_DEPTH) {
    return;
  }

  if (isJsonArray(value)) {
    for (const element of value) {
      collectQueries(element, depth + 1, found);
    }

    return;
  }

  if (!isJsonObject(value)) {
    return;
  }

  for (const [key, nested] of Object.entries(value)) {
    if (QUERY_KEYS.has(key)) {
      const queries = isJsonArray(nested) ? nested : [nested];

      found.push(...queries.flatMap((query) => Option.toArray(textOf(query))));
    } else {
      collectQueries(nested, depth + 1, found);
    }
  }
};

const searchQueriesOf = (args: Schema.Json): ReadonlyArray<string> => {
  const found: Array<string> = [];

  collectQueries(args, 0, found);

  return Arr.dedupe(found);
};

const callPathOf = (call: Schema.Json): Option.Option<string> => {
  if (!isJsonObject(call)) {
    return Option.none();
  }

  const { path } = call;

  return Predicate.isString(path) ? Option.some(path) : Option.none();
};

const executorCallPaths = (
  args: Schema.Json
): Option.Option<ReadonlyArray<string>> => {
  if (!isJsonObject(args)) {
    return Option.none();
  }

  const { calls } = args;

  if (isJsonArray(calls)) {
    return calls.length === 0
      ? Option.none()
      : Option.all(calls.map(callPathOf));
  }

  return Option.map(callPathOf(calls ?? args), Arr.of);
};

const isSearchPath = (path: string): boolean =>
  SEARCH_PATH.test(path.split(".").at(-1) ?? path);

const isWebSearchCall = (name: string, args: Schema.Json): boolean => {
  const lowered = name.toLowerCase();

  return (
    WEB_SEARCH_TOOLS.has(lowered) ||
    (lowered === EXECUTOR_CALL_TOOL &&
      Option.exists(executorCallPaths(args), (paths) =>
        paths.every(isSearchPath)
      ))
  );
};

export const searchResultsOf = (
  args: Schema.Json,
  output: string
): Option.Option<WebSearch> => {
  const parsed = parseOutput(output);

  if (parsed.results.length === 0 && !parsed.listedNothing) {
    return Option.none();
  }

  return Option.some({
    queries: Arr.dedupe([...searchQueriesOf(args), ...parsed.queries]),
    results: parsed.results,
  });
};

export const webSearchOf = (
  name: string,
  args: Schema.Json,
  output: string
): Option.Option<WebSearch> =>
  isWebSearchCall(name, args) ? searchResultsOf(args, output) : Option.none();
