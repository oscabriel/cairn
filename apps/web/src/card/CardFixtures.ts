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

export const unreadyCheck = (
  spec: string,
  reason: ModelCheckFailure
): ReadonlyArray<ModelCheck> => [
  { spec, resolution: Resolution.cases.Unresolved.make({ reason }) },
];

export const threadId = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a0001");

export const contextFor = (
  approvals: Schema.Json,
  hasClient = true,
  thread: ThreadId = threadId
): CardContext => ({
  threadId: Option.some(thread),
  approvals,
  hasClient,
});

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

export const showing = (approvals: Schema.Json, hasClient = true) =>
  inform(initialRequestCardModel, contextFor(approvals, hasClient)).model;

export const step = (
  model: RequestCardModel,
  message: RequestCardMessage
): CardStep => update(model, message, propsFor(model));

export const run = (
  model: RequestCardModel,
  ...messages: ReadonlyArray<RequestCardMessage>
): CardStep =>
  Array.reduce(messages, nothingYet(model), (last, message): CardStep =>
    step(last.model, message)
  );

export const nothingYet = (model: RequestCardModel): CardStep => ({
  model,
  commands: [],
  events: [],
});

interface NamedCommand {
  readonly name: string;
}

export const argsOf =
  <A>(schema: Schema.Decoder<A>) =>
  (command: NamedCommand): A =>
    Schema.decodeUnknownSync(schema)(
      Predicate.hasProperty(command, "args") ? command.args : undefined
    );

export const asked = (commands: CardStep["commands"]) =>
  commands.map((command) => ({
    name: command.name,
    args: Predicate.hasProperty(command, "args") ? command.args : undefined,
  }));

export type CardScene = HtmlScene.Steps<typeof RequestCardComponent>;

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

const textsOf = (scene: CardScene, locator: Locator.Locator) =>
  scene.all(locator).map((node) => Locator.textOf(node));

export type CardStory = Story.Steps<typeof RequestCardComponent>;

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

export const expectClass = (
  scene: CardScene,
  locator: Locator.Locator,
  name: string,
  has = true
): void => {
  const classes = (scene.get(locator).attrs?.class ?? "").split(/\s+/u);

  assert.strictEqual(classes.includes(name), has, classes.join(" "));
};

export const expectDisabled = (
  scene: CardScene,
  locator: Locator.Locator,
  disabled = true
): CardScene =>
  scene
    .expect(locator)
    .toHaveAttribute("aria-disabled", disabled ? "true" : false);

export const cardLines = Locator.inside(
  Locator.testId("request-card"),
  Locator.tag("dl")
);
