import { ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Redacted, Schema } from "effect";

import { BrainHttp } from "../src/queries/BrainHttp.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";

const SentMessage = Schema.fromJsonString(
  Schema.Struct({ text: Schema.String })
);

const decodeSentMessage = Schema.decodeUnknownOption(SentMessage);

describe("long messages", () => {
  it.effect("sends a message far over a display line to the brain whole", () =>
    Effect.gen(function* () {
      const attic = serverOf("attic.example.test", "Attic", "attic-token");
      const seen: Array<SeenRequest> = [];
      const dials = yield* Queue.unbounded<Dial>();
      const target: BrainTarget = {
        baseUrl: urlOf(`http://${attic.host}`),
        token: Option.some(Redacted.make("attic-token")),
      };
      const text = `${"The heron waits by the reeds. ".repeat(700).slice(0, 19_990)} end-heron`;

      const failure = yield* Effect.gen(function* () {
        const http = yield* BrainHttp;

        return yield* Effect.flip(
          http.submitTurn(target, ThreadId.make("thread-1"), {
            text,
            requestId: RequestId.make("req-long-web"),
          })
        );
      }).pipe(Effect.provide(fakeBrainsLayer([attic], seen, dials, true)));

      const sent = seen
        .filter((request) => request.path === "/api/threads/thread-1/messages")
        .flatMap((request) =>
          Option.toArray(Option.flatMap(request.body, decodeSentMessage))
        );

      assert.deepStrictEqual(
        {
          length: text.length,
          sent: sent.map((body) => body.text === text),
          reason: failure._tag === "BrainRequestFailed" ? failure.reason : "",
        },
        { length: 20_000, sent: [true], reason: "refused" }
      );
    })
  );
});
