import { describe, expect, it } from "@effect/vitest";

import { AppRoute, parseAppRoute } from "./Route.ts";

describe(parseAppRoute, () => {
  it("names a thread for a well-formed thread id", () => {
    expect(parseAppRoute("/t/0190f0c0-0000-7000-8000-0000000000a1")._tag).toBe(
      "Thread"
    );
  });

  it("is NotFound for a thread path with a malformed id", () => {
    expect(parseAppRoute("/t/not-an-id")).toStrictEqual(
      AppRoute.NotFound({ params: { "*": "t/not-an-id" } })
    );
  });
});
