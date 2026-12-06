import { Effect, Layer, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { Steps } from "effect/ui/testing";

import { CairnConnection } from "../connection/Connection.ts";
import type { Child } from "../ui/Child.ts";
import {
  DetectPlatform,
  FetchPreviousThreads,
  LoadScratch,
  ReadClock,
  shellCommandLayers,
} from "./Command.ts";
import type { ShellCommand } from "./Command.ts";
import { Message } from "./Message.ts";

const SentJson = Schema.fromJsonString(Schema.Array(Message));

const encodeSent = Schema.encodeSync(SentJson);

const decodeSent = Schema.decodeUnknownSync(SentJson);

const SENT = Locator.testId("shell-test-sent");

export type Describe = (message: Message) => string;

const byTag: Describe = (message) => message._tag;

export const drawnComponent = (
  draw: (h: Html.H<Message>) => ReadonlyArray<Child<Message>>,
  describe: Describe = byTag
) =>
  Html.component({
    name: "ShellViewFixture",
    model: Schema.Struct({ sent: Schema.Array(Message) }),
    message: Message,
  }).make({
    init: () => ({ sent: [] }),
    update: ($, message) => $.evolve({ sent: (sent) => [...sent, message] }),
    view: (h, model) =>
      h.div.children(
        ...draw(h),
        h.output
          .attr("data-testid", "shell-test-sent")
          .attr("hidden", "")
          .children(encodeSent(model.sent)),
        h.output
          .attr("data-testid", "shell-test-words")
          .attr("hidden", "")
          .children(model.sent.map(describe).join(","))
      ),
  });

export const WORDS = Locator.testId("shell-test-words");

export type DrawnScene = HtmlScene.Steps<ReturnType<typeof drawnComponent>>;

export const runDrawn = (
  draw: (h: Html.H<Message>) => ReadonlyArray<Child<Message>>,
  steps: (scene: DrawnScene) => void,
  describe: Describe = byTag
): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const scene = yield* HtmlScene.make(drawnComponent(draw, describe), {});

        steps(scene);
      })
    )
  );
};

export const sentBy = (scene: DrawnScene): ReadonlyArray<Message> =>
  decodeSent(Locator.textOf(scene.current.get(SENT)));

export const commandNames = (
  commands: ReadonlyArray<ShellCommand> | undefined
): ReadonlyArray<string> => (commands ?? []).map((command) => command.name);

const unusedServices = shellCommandLayers.pipe(
  Layer.provide(Layer.mock(CairnConnection)({})),
  Layer.provide(KeyValueStore.layerMemory)
);

export const runOnly = (
  commands: ReadonlyArray<ShellCommand> | undefined
): Message => {
  const [command] = commands ?? [];

  if (command === undefined) {
    throw new Error("no command");
  }

  const { effect } = command;

  if (effect === undefined) {
    throw new Error("a stream command");
  }

  return Effect.runSync(Effect.provide(effect, unusedServices));
};

export const containing = (text: string): RegExp =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

const RequestArgs = Schema.Struct({ request: Schema.Int });

const decodeRequest = Schema.decodeUnknownSync(RequestArgs);

export const settleStart = <S extends Steps.Steps.Any>(steps: S): S => {
  for (const { command } of steps.current.pending) {
    if (command.name === LoadScratch.key) {
      steps.resolve(
        LoadScratch,
        Message.LoadedScratch({ threadId: Option.none() })
      );
    } else if (command.name === ReadClock.name) {
      steps.resolve(ReadClock, Message.Ticked({ nowMs: 0 }));
    } else if (command.name === DetectPlatform.name) {
      steps.resolve(DetectPlatform, Message.DetectedPlatform({ isMac: false }));
    } else if (command.name === FetchPreviousThreads.key) {
      steps.resolve(
        FetchPreviousThreads,
        Message.FailedPreviousThreads({
          request: decodeRequest(command.args).request,
          message: "offline",
        })
      );
    }
  }

  return steps;
};
