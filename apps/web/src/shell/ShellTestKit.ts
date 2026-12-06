// The shell's test kit: a stand-in component that draws the shell's view helpers alone and keeps
// every Message they send, so an `HtmlScene` checks what a view draws and sends as the user would
// see it; `runOnly`, which runs a Command that needs no service to its Message; and `settleStart`,
// which answers the Commands the shell issues as it starts. Imported by tests only.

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

/** Where the stand-in lists what its views sent, as JSON. */
const SENT = Locator.testId("shell-test-sent");

/** How a test words a sent Message in `WORDS`; by default, its tag. */
export type Describe = (message: Message) => string;

const byTag: Describe = (message) => message._tag;

/**
 * A component drawing `draw`'s shell views, keeping the Messages they send in order: as JSON, and
 * as `describe` words them, comma separated, in `WORDS`.
 */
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

/** Where the stand-in words what its views sent, comma separated. */
export const WORDS = Locator.testId("shell-test-words");

/** The steps of a scene over `drawnComponent`. */
export type DrawnScene = HtmlScene.Steps<ReturnType<typeof drawnComponent>>;

/** Runs an `HtmlScene` test synchronously against `draw`'s shell views. */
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

/** The Messages the drawn views sent so far, in order. */
export const sentBy = (scene: DrawnScene): ReadonlyArray<Message> =>
  decodeSent(Locator.textOf(scene.current.get(SENT)));

/** The names of `commands`, in order. */
export const commandNames = (
  commands: ReadonlyArray<ShellCommand> | undefined
): ReadonlyArray<string> => (commands ?? []).map((command) => command.name);

/**
 * The shell's Command services over a connection and a store that fail on use: the minting
 * Commands `runOnly` runs touch neither.
 */
const unusedServices = shellCommandLayers.pipe(
  Layer.provide(Layer.mock(CairnConnection)({})),
  Layer.provide(KeyValueStore.layerMemory)
);

/** Runs the first Command a step asked for, which needs no service, to its Message. */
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

/** A pattern matching text that contains `text`, for `toHaveText`. */
export const containing = (text: string): RegExp =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

const RequestArgs = Schema.Struct({ request: Schema.Int });

const decodeRequest = Schema.decodeUnknownSync(RequestArgs);

/**
 * Answers the Commands the shell issues as it starts: no scratch thread saved, the clock at 0, not
 * a Mac, and the earlier project threads unread.
 */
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
