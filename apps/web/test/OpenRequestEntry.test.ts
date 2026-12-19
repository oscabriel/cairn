import { ApprovalId, BrainId, ThreadId } from "@cairn/domain/Ids";
import { requestPath } from "@cairn/domain/ThreadAddress";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option, Stream } from "effect";

import "../src/App.ts";
import "../src/AppServices.ts";

const WATER_PATH = requestPath(
  BrainId.make("brain-home"),
  ThreadId.make("thread-garden"),
  ApprovalId.make("approval-water")
);

const tapWhileMounting = (worker: EventTarget, port: MessagePort) => {
  Object.defineProperty(document, "querySelector", {
    configurable: true,
    value: (selector: string) => {
      if (selector === "#app") {
        worker.dispatchEvent(
          new MessageEvent("message", {
            data: { type: "open", url: WATER_PATH },
            ports: [port],
          })
        );
      }

      return [...document.querySelectorAll(selector)][0] ?? null;
    },
  });
};

describe("the page's entry module", () => {
  it.live("opens a notification tapped before the app has mounted", () =>
    Effect.gen(function* () {
      const worker = new EventTarget();
      const channel = new MessageChannel();
      const main = document.createElement("div");

      main.id = "app";
      document.body.append(main);
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: worker,
      });
      tapWhileMounting(worker, channel.port2);

      const answer = yield* Effect.forkChild(
        Stream.fromEventListener<MessageEvent>(channel.port1, "message").pipe(
          Stream.runHead
        ),
        { startImmediately: true }
      );

      channel.port1.start();
      yield* Effect.promise(async () => await import("../src/main.ts"));
      assert.deepStrictEqual(
        Option.map(yield* Fiber.join(answer), ({ data }) => data as unknown),
        Option.some({ type: "opened" })
      );
    })
  );
});
