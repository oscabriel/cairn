// A story over the root's pure `update` (`Update.ts`): a Model given, Messages sent, the Model
// checked, and the Commands each step issued checked and resolved with the Message they would have
// answered. Every Command must be resolved before the next Message and by the story's end (`drop`
// takes one that answers nothing, such as a navigation), so a story is the full account of what the
// root asked for. Only tests import this module.

import { Array, Equal, Option, Predicate } from "effect";

import type { RootCommand } from "./Command.ts";
import type { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { connectingModel } from "./TestFixtures.ts";
import type { Step } from "./Update.ts";

/** A Command definition (`Command.make`) or a `Command.Service` class: matches every run of it. */
interface Definition {
  readonly make: unknown;
}

/** What a step matches a pending Command by: its definition, or an issued Command and its args. */
export type Matcher = Definition | RootCommand;

const isDefinition = (matcher: Matcher): matcher is Definition =>
  Predicate.hasProperty(matcher, "make");

/**
 * The name a definition's Commands carry: a `Command.Service` class's key (its own `name` is the
 * JavaScript class's), or a `Command.make` definition's name.
 */
export const nameOf = (definition: Definition): string => {
  if (
    Predicate.hasProperty(definition, "key") &&
    Predicate.isString(definition.key)
  ) {
    return definition.key;
  }

  return Predicate.hasProperty(definition, "name") &&
    Predicate.isString(definition.name)
    ? definition.name
    : "";
};

const matches = (matcher: Matcher, command: RootCommand): boolean =>
  isDefinition(matcher)
    ? nameOf(matcher) === command.name
    : matcher.name === command.name && Equal.equals(matcher.args, command.args);

const format = (matcher: Matcher): string =>
  isDefinition(matcher)
    ? nameOf(matcher)
    : `${matcher.name} ${JSON.stringify(matcher.args)}`;

const formatAll = (commands: ReadonlyArray<Matcher>): string =>
  commands.length === 0
    ? "    (none)"
    : commands.map((command) => `    ${format(command)}`).join("\n");

/** The root's update, as a story runs it. */
export type Update = (model: Model, message: Message) => Step;

/** Where a story is: its Model and the Commands still pending. */
export interface Simulation {
  readonly model: Model;
  readonly commands: ReadonlyArray<RootCommand>;
}

/** One step of a story, given the update it runs. */
export type StoryStep = (simulation: Simulation, update: Update) => Simulation;

/** The names of the Commands an update issued. */
export const names = (step: Step): ReadonlyArray<string> =>
  step.commands.map(({ name }) => name);

/** Sends `message_`; no Command may be pending. */
export const message =
  (message_: Message): StoryStep =>
  (simulation, update) => {
    if (simulation.commands.length > 0) {
      throw new Error(
        `Commands were still pending when a new Message was sent:\n\n${formatAll(simulation.commands)}`
      );
    }

    const next = update(simulation.model, message_);

    return { model: next.model, commands: next.commands };
  };

/** Sends the Message `toMessage` makes of the current Model, such as one naming its epoch. */
export const messageFrom =
  (toMessage: (current: Model) => Message): StoryStep =>
  (simulation, update) =>
    message(toMessage(simulation.model))(simulation, update);

/** Checks the Model. */
export const model =
  (check: (current: Model) => void): StoryStep =>
  (simulation) => {
    check(simulation.model);

    return simulation;
  };

/** Runs `steps` in order. */
export const steps =
  (...each: ReadonlyArray<StoryStep>): StoryStep =>
  (simulation, update) =>
    Array.reduce(each, simulation, (current, step) => step(current, update));

const take = (
  simulation: Simulation,
  matcher: Matcher
): Option.Option<ReadonlyArray<RootCommand>> => {
  const found = simulation.commands.filter((command) =>
    matches(matcher, command)
  );

  if (found.length > 1) {
    throw new Error(
      `"${format(matcher)}" matches more than one pending Command:\n\n${formatAll(found)}\n\nPass an issued Command with its args.`
    );
  }

  return Option.map(
    Array.findFirstIndex(simulation.commands, (command) =>
      matches(matcher, command)
    ),
    (index) => Array.remove(simulation.commands, index)
  );
};

const missing = (simulation: Simulation, matcher: Matcher): Error =>
  new Error(
    `No pending Command matches "${format(matcher)}".\n\nPending Commands:\n${formatAll(simulation.commands)}`
  );

/** Resolves the pending Command `matcher` names with `answer`, which the update then takes. */
const resolve =
  (matcher: Matcher, answer: Message): StoryStep =>
  (simulation, update) =>
    Option.match(take(simulation, matcher), {
      onNone: () => {
        throw missing(simulation, matcher);
      },
      onSome: (rest) => {
        const next = update(simulation.model, answer);

        return { model: next.model, commands: [...rest, ...next.commands] };
      },
    });

/** Takes the pending Command `matcher` names, which answers nothing (it sends `Component.noop`). */
const drop =
  (matcher: Matcher): StoryStep =>
  (simulation) =>
    Option.match(take(simulation, matcher), {
      onNone: () => {
        throw missing(simulation, matcher);
      },
      onSome: (rest) => ({ ...simulation, commands: rest }),
    });

/** Checks that the pending Commands are exactly `matchers`, in any order. */
const expectExact =
  (...matchers: ReadonlyArray<Matcher>): StoryStep =>
  (simulation) => {
    const consumed = new Set<number>();

    const unmatched = matchers.filter((matcher) => {
      const index = simulation.commands.findIndex(
        (command, at) => !consumed.has(at) && matches(matcher, command)
      );

      if (index === -1) {
        return true;
      }

      consumed.add(index);

      return false;
    });

    if (unmatched.length > 0 || consumed.size < simulation.commands.length) {
      throw new Error(
        `Expected exactly these Commands:\n\n${formatAll(matchers)}\n\nBut found:\n\n${formatAll(simulation.commands)}`
      );
    }

    return simulation;
  };

/** Checks that each of `matchers` is pending. */
const expectHas =
  (...matchers: ReadonlyArray<Matcher>): StoryStep =>
  (simulation) => {
    const absent = matchers.filter(
      (matcher) =>
        !simulation.commands.some((command) => matches(matcher, command))
    );

    if (absent.length > 0) {
      throw new Error(
        `Expected to find Commands:\n\n${formatAll(absent)}\n\nBut the pending Commands are:\n\n${formatAll(simulation.commands)}`
      );
    }

    return simulation;
  };

/** Checks that nothing is pending. */
const expectNone = (): StoryStep => expectExact();

/** The Command steps. */
export const Command = { resolve, drop, expectExact, expectHas, expectNone };

/** Sets the Model, as the story's first step does. */
export const given =
  (start: Model): StoryStep =>
  (simulation) => ({ ...simulation, model: start });

/**
 * Runs a story over `update` from `connectingModel` (its first step is usually `given`), then fails
 * if a Command is still pending.
 */
export const story = (
  update: Update,
  ...each: ReadonlyArray<StoryStep>
): Simulation => {
  const done = steps(...each)({ model: connectingModel, commands: [] }, update);

  if (done.commands.length > 0) {
    throw new Error(
      `The story ended with Commands still pending:\n\n${formatAll(done.commands)}`
    );
  }

  return done;
};
