import { ClaudeUsage } from "@cairn/bridge/ClaudeUsage";
import type { ProviderUsage, UsageSnapshot } from "@cairn/protocol/Usage";
import { assert, describe, it } from "@effect/vitest";
import {
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";

import { BridgeProvider } from "../models/BridgeProvider.ts";
import { ModelRuntimeError, PiModelSource } from "../models/PiModelSource.ts";
import { OPENCODE_GO_PROVIDER, UsageFeed } from "./UsageFeed.ts";
import { OPENCODE_GO_READY, providersOf } from "./UsageTestKit.ts";

const claudeRows = (used: number): ReadonlyArray<ProviderUsage> => [
  {
    provider: "claude-bridge",
    reading: "read",
    windows: [
      {
        id: "five_hour",
        label: "Session",
        used: Option.some(used),
        resetsAt: Option.none(),
        exhausted: false,
      },
    ],
    checkedAt: Option.none(),
  },
];

const notUsed = Effect.die("not used by this test");

const bridgeOver = (
  rows: SubscriptionRef.SubscriptionRef<ReadonlyArray<ProviderUsage>>
) =>
  Layer.succeed(BridgeProvider, {
    claude: Option.none(),
    usage: Option.some(
      ClaudeUsage.of({
        current: notUsed,
        changes: Stream.die("not used by this test"),
        watch: SubscriptionRef.changes(rows),
        observe: () => notUsed,
        probe: notUsed,
      })
    ),
  });

const summary = (frame: UsageSnapshot) =>
  frame.providers.map((row) => [
    row.provider,
    row.windows.map((window) => [window.id, window.used]),
  ]);

const firstFrame = Effect.gen(function* () {
  const feed = yield* UsageFeed;

  return yield* feed.snapshots.pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow)
  );
});

const nextFrame = (
  frames: Queue.Dequeue<UsageSnapshot>,
  done: (frame: UsageSnapshot) => boolean
) =>
  Effect.gen(function* () {
    for (;;) {
      const frame = yield* Queue.take(frames);

      if (done(frame)) {
        return frame;
      }
    }
  });

describe("the usage feed beyond the bridge", () => {
  it.effect(
    "sends Claude's row then OpenCode Go's, and keeps OpenCode Go's row when Claude's changes",
    () =>
      Effect.gen(function* () {
        const claude = yield* SubscriptionRef.make(claudeRows(0.2));
        const frames = yield* Queue.unbounded<UsageSnapshot>();

        yield* Effect.gen(function* () {
          const feed = yield* UsageFeed;

          const watcher = yield* Effect.forkChild(
            feed.snapshots.pipe(
              Stream.runForEach((frame) => Queue.offer(frames, frame))
            )
          );

          const both = yield* nextFrame(frames, (frame) =>
            frame.providers.some((row) => row.provider === OPENCODE_GO_PROVIDER)
          );

          assert.deepStrictEqual(summary(both), [
            ["claude-bridge", [["five_hour", Option.some(0.2)]]],
            [OPENCODE_GO_PROVIDER, []],
          ]);

          yield* SubscriptionRef.set(claude, claudeRows(0.7));

          const changed = yield* nextFrame(frames, (frame) =>
            frame.providers.some((row) =>
              row.windows.some((window) => Option.contains(window.used, 0.7))
            )
          );

          assert.deepStrictEqual(summary(changed), [
            ["claude-bridge", [["five_hour", Option.some(0.7)]]],
            [OPENCODE_GO_PROVIDER, []],
          ]);
          assert.deepStrictEqual(changed.providers[1], both.providers[1]);

          yield* Fiber.interrupt(watcher);
        }).pipe(
          Effect.provide(
            UsageFeed.layer.pipe(
              Layer.provide(bridgeOver(claude)),
              Layer.provide(providersOf([OPENCODE_GO_READY]))
            )
          )
        );
      })
  );

  it.effect(
    "adds OpenCode Go as unsupported while it is ready, with no windows and no check time",
    () =>
      Effect.gen(function* () {
        const frame = yield* firstFrame;

        assert.deepStrictEqual(
          frame.providers.map((row) => [
            row.provider,
            row.reading,
            row.windows.length,
            Option.isSome(row.checkedAt),
          ]),
          [[OPENCODE_GO_PROVIDER, "unsupported", 0, false]]
        );
      }).pipe(
        Effect.provide(
          UsageFeed.layer.pipe(
            Layer.provide(providersOf([OPENCODE_GO_READY])),
            Layer.provide(BridgeProvider.layerOff)
          )
        )
      )
  );

  it.effect(
    "adds no OpenCode Go row while it is missing, or when the catalog cannot be read",
    () =>
      Effect.gen(function* () {
        for (const models of [
          providersOf([{ ...OPENCODE_GO_READY, state: "missing" }]),
          Layer.succeed(
            PiModelSource,
            PiModelSource.of({
              catalog: () => Effect.die("not used by this test"),
              providers: Effect.fail(
                new ModelRuntimeError({
                  message: "unreadable catalog",
                  operation: "PiModelSource.providers",
                  cause: "test",
                })
              ),
            })
          ),
        ]) {
          const frame = yield* firstFrame.pipe(
            Effect.provide(
              UsageFeed.layer.pipe(
                Layer.provide(models),
                Layer.provide(BridgeProvider.layerOff)
              )
            )
          );

          assert.deepStrictEqual(frame.providers, []);
        }
      })
  );
});
