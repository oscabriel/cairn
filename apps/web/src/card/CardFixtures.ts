// What the card's tests share (`RequestCard.test.ts`, `BriefCard.test.ts`, `BudgetCard.test.ts`):
// model checks as `models.check` answers them (6B), the card's props for a Model, its transitions
// driven with the props a Model stands for, and an `HtmlScene` of `RequestCardComponent` started
// from a Model, with the containment checks the scenes read text by. Imported by tests only.

import { Resolution } from "@cairn/client-logic/BriefGo";
import { ThreadId } from "@cairn/protocol/Ids";
import type { ModelRef, ThinkingLevel } from "@cairn/protocol/Models";
import { ModelSpec } from "@cairn/protocol/ModelSpecs";
import type { ModelCheck, ModelCheckFailure } from "@cairn/protocol/ModelSpecs";
import { assert } from "@effect/vitest";
import { Array, Effect, Option, Predicate, Schema } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import type { RequestCardMessage } from "./Message.ts";
import { initialRequestCardModel } from "./Model.ts";
import type {
  CardContext,
  RequestCardModel,
  RequestCardProps,
} from "./Model.ts";
import { inform, update } from "./Update.ts";
import type { CardStep } from "./Update.ts";
import { RequestCardComponent } from "./View.ts";

/** `spec` resolved to `model` at `level`. */
export const resolvedCheck = (
  spec: string,
  model: ModelRef,
  level: ThinkingLevel
): ReadonlyArray<ModelCheck> => [
  {
    spec,
    resolution: Resolution.cases.Resolved.make({
      resolved: {
        spec: ModelSpec.make(spec),
        model,
        thinkingLevel: level,
        priced: false,
      },
    }),
  },
];

/** `spec` not ready, for `reason`. */
export const unreadyCheck = (
  spec: string,
  reason: ModelCheckFailure
): ReadonlyArray<ModelCheck> => [
  { spec, resolution: Resolution.cases.Unresolved.make({ reason }) },
];

/** The thread the tests open. */
export const threadId = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a0001");

/** The context of `thread` with `approvals`, connected unless `hasClient` says not. */
export const contextFor = (
  approvals: Schema.Json,
  hasClient = true,
  thread: ThreadId = threadId
): CardContext => ({
  threadId: Option.some(thread),
  approvals,
  hasClient,
});

/** The props a parent passes for the card `model` holds: its context and composer as it saw them. */
export const propsFor = (model: RequestCardModel): RequestCardProps => ({
  threadId: model.threadId,
  approvals: model.approvals,
  hasClient: model.hasClient,
  composer: {
    focused: model.typing.focused,
    keystrokes: model.composerKeystrokes,
    sends: model.composerSends,
  },
});

/** The card with no thread before, told `approvals` of the test thread. */
export const showing = (approvals: Schema.Json, hasClient = true) =>
  inform(initialRequestCardModel, contextFor(approvals, hasClient)).model;

/** One message through the card's update, with the props `model` stands for. */
export const step = (
  model: RequestCardModel,
  message: RequestCardMessage
): CardStep => update(model, message, propsFor(model));

/** Messages through the card's update from `model`, keeping the last step's Commands and Events. */
export const run = (
  model: RequestCardModel,
  ...messages: ReadonlyArray<RequestCardMessage>
): CardStep =>
  Array.reduce(messages, nothingYet(model), (last, message): CardStep =>
    step(last.model, message)
  );

/** `model`, with no Command or Event yet. */
export const nothingYet = (model: RequestCardModel): CardStep => ({
  model,
  commands: [],
  events: [],
});

/** An issued Command or an interrupt, as a test reads one: by its name, and its args if any. */
interface NamedCommand {
  readonly name: string;
}

/**
 * A Command's args, read with its args `schema`, which compare by value (its effect does not). An
 * interrupt has none, and fails to decode.
 */
export const argsOf =
  <A>(schema: Schema.Decoder<A>) =>
  (command: NamedCommand): A =>
    Schema.decodeUnknownSync(schema)(
      Predicate.hasProperty(command, "args") ? command.args : undefined
    );

/** Commands as their names and arguments, which compare by value (their effects do not). */
export const asked = (commands: CardStep["commands"]) =>
  commands.map((command) => ({
    name: command.name,
    args: Predicate.hasProperty(command, "args") ? command.args : undefined,
  }));

/** A scene of the card. */
export type CardScene = HtmlScene.Steps<typeof RequestCardComponent>;

/**
 * Runs `steps` on a scene of the card started from `model`, with the props it stands for. Anything
 * left pending or unacknowledged when the steps end fails the test.
 */
export const cardScene = (
  model: RequestCardModel,
  steps: (scene: CardScene) => void
): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const scene = yield* HtmlScene.make(
          RequestCardComponent,
          propsFor(model)
        );

        steps(scene.given(model));
      })
    )
  );
};

/** The text of every element `locator` finds, in document order. */
const textsOf = (scene: CardScene, locator: Locator.Locator) =>
  scene.all(locator).map((node) => Locator.textOf(node));

/** A story of the card. */
export type CardStory = Story.Steps<typeof RequestCardComponent>;

/**
 * Runs `steps` on a story of the card started from `model`, with the props it stands for. Anything
 * left pending or unacknowledged when the steps end fails the test.
 */
export const cardStory = (
  model: RequestCardModel,
  steps: (story: CardStory) => void
): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const story = yield* Story.make(RequestCardComponent, propsFor(model));

        steps(story.given(model));
      })
    )
  );
};

/** Asserts that an element `locator` finds holds `text` in its text. */
export const expectContains = (
  scene: CardScene,
  locator: Locator.Locator,
  text: string
): void => {
  const texts = textsOf(scene, locator);

  assert.isTrue(
    texts.some((found) => found.includes(text)),
    `expected ${locator.description} to contain ${JSON.stringify(text)}; found ${JSON.stringify(texts)}`
  );
};

/** Asserts that no element `locator` finds holds `text` in its text. */
export const expectLacks = (
  scene: CardScene,
  locator: Locator.Locator,
  text: string
): void => {
  const texts = textsOf(scene, locator);

  assert.isFalse(
    texts.some((found) => found.includes(text)),
    `expected ${locator.description} not to contain ${JSON.stringify(text)}; found ${JSON.stringify(texts)}`
  );
};

/** Asserts that the one element `locator` finds has the class token `name`, or has not with `false`. */
export const expectClass = (
  scene: CardScene,
  locator: Locator.Locator,
  name: string,
  has = true
): void => {
  const classes = (scene.get(locator).attrs?.class ?? "").split(/\s+/u);

  assert.strictEqual(classes.includes(name), has, classes.join(" "));
};

/**
 * Asserts that the one element `locator` finds is disabled, or is not with `false`. The card's
 * buttons stay focusable when disabled, so they say it with `aria-disabled`.
 */
export const expectDisabled = (
  scene: CardScene,
  locator: Locator.Locator,
  disabled = true
): CardScene =>
  scene
    .expect(locator)
    .toHaveAttribute("aria-disabled", disabled ? "true" : false);

/** The card's record lines (`dl`) inside the card. */
export const cardLines = Locator.inside(
  Locator.testId("request-card"),
  Locator.tag("dl")
);
