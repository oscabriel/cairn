import { Array, Equal, Option, Predicate } from "effect";

import type { RootCommand } from "./Command.ts";
import type { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { connectingModel } from "./TestFixtures.ts";
import type { Step } from "./Update.ts";

interface Definition {
  readonly make: unknown;
}

export type Matcher = Definition | RootCommand;

const isDefinition = (matcher: Matcher): matcher is Definition =>
  Predicate.hasProperty(matcher, "make");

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

export type Update = (model: Model, message: Message) => Step;

export interface Simulation {
  readonly model: Model;
  readonly commands: ReadonlyArray<RootCommand>;
}

export type StoryStep = (simulation: Simulation, update: Update) => Simulation;

export const names = (step: Step): ReadonlyArray<string> =>
  step.commands.map(({ name }) => name);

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

export const messageFrom =
  (toMessage: (current: Model) => Message): StoryStep =>
  (simulation, update) =>
    message(toMessage(simulation.model))(simulation, update);

export const model =
  (check: (current: Model) => void): StoryStep =>
  (simulation) => {
    check(simulation.model);

    return simulation;
  };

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

const drop =
  (matcher: Matcher): StoryStep =>
  (simulation) =>
    Option.match(take(simulation, matcher), {
      onNone: () => {
        throw missing(simulation, matcher);
      },
      onSome: (rest) => ({ ...simulation, commands: rest }),
    });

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

const expectNone = (): StoryStep => expectExact();

export const Command = { resolve, drop, expectExact, expectHas, expectNone };

export const given =
  (start: Model): StoryStep =>
  (simulation) => ({ ...simulation, model: start });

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
