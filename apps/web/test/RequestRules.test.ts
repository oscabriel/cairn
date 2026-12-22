import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Redacted } from "effect";

import {
  callFailureText,
  UNSENDABLE_REQUEST_TEXT,
} from "../src/features/Describe.ts";
import { BrainHttp } from "../src/queries/BrainHttp.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";

describe("a request that breaks the brain's rules", () => {
  it.effect("stays in the page, which says nothing was sent", () =>
    Effect.gen(function* () {
      const attic = serverOf("attic.example.test", "Attic", "attic-token");
      const seen: Array<SeenRequest> = [];
      const dials = yield* Queue.unbounded<Dial>();
      const failure = yield* Effect.gen(function* () {
        const http = yield* BrainHttp;

        return yield* http.createRepo(
          {
            baseUrl: urlOf("http://attic.example.test"),
            token: Option.some(Redacted.make("attic-token")),
          },
          { title: "Heron survey", parent: `/${"reeds/".repeat(1000)}` }
        );
      }).pipe(
        Effect.provide(fakeBrainsLayer([attic], seen, dials, false)),
        Effect.flip
      );

      assert.strictEqual(failure.reason, "invalid_input");
      assert.strictEqual(callFailureText(failure), UNSENDABLE_REQUEST_TEXT);
      assert.deepStrictEqual(seen, []);
    })
  );
});
