import {
  DEFAULT_HAND_HOME,
  HAND_TITLE_RULE,
  HandConfig,
  HandHome,
  HandHost,
  HandProgramPath,
  HandTitle,
} from "@cairn/domain/HandStatus";
import { HandName, HandPath } from "@cairn/domain/Types";
import { Option, Schema } from "effect";

import type { FieldContent } from "../../kit/Field.ts";

export const HandField = Schema.Literals([
  "title",
  "name",
  "host",
  "runtime",
  "agent",
  "home",
]);

export type HandField = typeof HandField.Type;

export const HandDraft = Schema.Struct({
  title: Schema.String,
  name: Schema.String,
  host: Schema.String,
  runtime: Schema.String,
  agent: Schema.String,
  home: Schema.String,
});

export type HandDraft = typeof HandDraft.Type;

export const EMPTY_HAND_DRAFT: HandDraft = {
  title: "",
  name: "",
  host: "",
  runtime: "",
  agent: "",
  home: DEFAULT_HAND_HOME,
};

export const HAND_FIELD_LABEL: Readonly<Record<HandField, string>> = {
  title: "Title",
  name: "Name",
  host: "SSH host",
  runtime: "Runtime path",
  agent: "Codex path",
  home: "Cairn's folder there",
};

export const HAND_FIELD_HINT: Readonly<Record<HandField, string>> = {
  title: "What you call it, such as Mac.",
  name: "The short id a captain uses, such as mac. It cannot change later.",
  host: "A host or alias from the SSH config of the brain's own host, the one that works with ssh there.",
  runtime: "The absolute path of Node or Bun on that machine.",
  agent: "The absolute path of Codex on that machine.",
  home: "Where Cairn keeps its records on that machine, from the login folder there.",
};

export const HAND_FIELD_HOLDS: Readonly<Record<HandField, FieldContent>> = {
  title: "words",
  name: "identifier",
  host: "path",
  runtime: "path",
  agent: "path",
  home: "path",
};

export const HAND_FIELD_EXAMPLE: Readonly<Record<HandField, string>> = {
  title: "Mac",
  name: "mac",
  host: "mac.local",
  runtime: "/opt/homebrew/bin/node",
  agent: "/opt/homebrew/bin/codex",
  home: DEFAULT_HAND_HOME,
};

const NAME_LIMIT = 32;

const FOLDER_LIMIT = 1024;

const isHost = Schema.is(HandHost);

const isHandTitle = Schema.is(HandTitle);

const isProgram = Schema.is(HandProgramPath);

const isHome = Schema.is(HandHome);

export const decodeHandName = Schema.decodeOption(HandName);

export const decodeHandFolder = Schema.decodeOption(HandPath);

export const decodeHandTitle = Schema.decodeOption(HandTitle);

const decodeConfig = Schema.decodeOption(HandConfig);

export const handConfigOfDraft = (
  draft: HandDraft
): Option.Option<HandConfig> =>
  decodeConfig({
    host: draft.host.trim(),
    runtime: draft.runtime.trim(),
    agent: draft.agent.trim(),
    home: draft.home.trim(),
  });

const nameProblem = (
  name: string,
  taken: ReadonlySet<string>
): Option.Option<string> => {
  if (/[A-Z]/u.test(name)) {
    return Option.some("Use lowercase letters.");
  }

  if (/[^a-z0-9-]/u.test(name)) {
    return Option.some("Use only lowercase letters, digits and hyphens.");
  }

  if (name.startsWith("-")) {
    return Option.some("Start with a letter or a digit.");
  }

  if (name.length > NAME_LIMIT) {
    return Option.some(`Use at most ${String(NAME_LIMIT)} characters.`);
  }

  return taken.has(name)
    ? Option.some(`${name} is registered already.`)
    : Option.none();
};

const programProblem = (path: string): Option.Option<string> => {
  if (!path.startsWith("/")) {
    return Option.some("Enter the absolute path, starting with /.");
  }

  return isProgram(path)
    ? Option.none()
    : Option.some("A path stays on one line.");
};

export const handFieldProblem = (
  field: HandField,
  typed: string,
  taken: ReadonlySet<string> = new Set()
): Option.Option<string> => {
  const value = typed.trim();

  if (value === "") {
    return Option.none();
  }

  switch (field) {
    case "title": {
      return isHandTitle(value) ? Option.none() : Option.some(HAND_TITLE_RULE);
    }
    case "name": {
      return nameProblem(value, taken);
    }
    case "host": {
      return isHost(value)
        ? Option.none()
        : Option.some(
            "Enter one host or alias, without spaces, options or a port. Put a port in the SSH config."
          );
    }
    case "runtime":
    case "agent": {
      return programProblem(value);
    }
    case "home": {
      return isHome(value)
        ? Option.none()
        : Option.some(
            "Use letters, digits, dots, hyphens and slashes, without spaces or ~."
          );
    }
    default: {
      return field satisfies never;
    }
  }
};

export const handFolderProblem = (typed: string): Option.Option<string> => {
  const value = typed.trim();

  if (value === "") {
    return Option.none();
  }

  if (!value.startsWith("/")) {
    return Option.some(
      "Enter the absolute path on that machine, starting with /."
    );
  }

  return value.length > FOLDER_LIMIT
    ? Option.some(`Use at most ${String(FOLDER_LIMIT)} characters.`)
    : Option.none();
};
