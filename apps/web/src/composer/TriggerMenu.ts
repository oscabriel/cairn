import { resolveComposerMenuActiveItemId } from "@cairn/client-logic/ComposerLogic";
import type {
  ComposerTrigger,
  ComposerTriggerKind,
} from "@cairn/client-logic/ComposerTrigger";
import { serializeComposerFileLink } from "@cairn/client-logic/ComposerTrigger";
import { modelPickerModelKey } from "@cairn/client-logic/ModelSearch";
import {
  searchSkills,
  searchSlashItems,
  skillSlashItem,
  SlashItem,
} from "@cairn/client-logic/SlashCommandSearch";
import { ModelRef } from "@cairn/protocol/Models";
import { Array, Option, Schema } from "effect";

import { targetProject } from "./Drafts.ts";
import type { Model } from "./Model.ts";
import { modelGroups } from "./Models.ts";

export const MenuAction = Schema.TaggedUnion({
  Insert: { text: Schema.String },
  ChooseModel: { model: ModelRef },
  OpenModels: {},
});

export type MenuAction = typeof MenuAction.Type;

const { ChooseModel, Insert, OpenModels } = MenuAction.cases;

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly action: MenuAction;
}

export interface MenuContents {
  readonly trigger: ComposerTrigger;
  readonly items: ReadonlyArray<MenuItem>;
  readonly loading: boolean;
  readonly error: Option.Option<string>;
  readonly activeId: Option.Option<string>;
}

const commands: ReadonlyArray<SlashItem> = [
  SlashItem.Command({
    id: "slash:model",
    command: "model",
    label: "/model",
    description: "Switch response model for this thread",
  }),
];

const skillsOf = (model: Model) =>
  Option.match(model.skills, {
    onNone: () => [],
    onSome: (skills) => skills.list,
  });

export const skillsPending = (model: Model): boolean =>
  Option.exists(
    targetProject(model),
    (project) =>
      !Option.exists(model.skills, (skills) => skills.projectId === project.id)
  );

const slashItems = (model: Model, query: string): ReadonlyArray<MenuItem> =>
  searchSlashItems(
    [...commands, ...skillsOf(model).map(skillSlashItem)],
    query
  ).map((item) =>
    SlashItem.$match(item, {
      Command: ({ description, id, label }) => ({
        id,
        label,
        description,
        action: OpenModels.make({}),
      }),
      Skill: ({ description, id, label, skill }) => ({
        id,
        label,
        description,
        action: Insert.make({ text: `/skill:${skill.name} ` }),
      }),
    })
  );

const skillItems = (model: Model, query: string): ReadonlyArray<MenuItem> =>
  searchSkills(skillsOf(model), query).map((skill) => ({
    id: `skill:${skill.name}`,
    label: `$${skill.name}`,
    description: skill.description,
    action: Insert.make({ text: `$${skill.name} ` }),
  }));

const pathItems = (model: Model, query: string): ReadonlyArray<MenuItem> => {
  const current =
    model.pathSearch.query === query.trim() &&
    Option.isNone(model.pathSearch.pending) &&
    Option.exists(targetProject(model), (project) =>
      Option.contains(model.pathSearch.projectId, project.id)
    );

  return current
    ? model.pathSearch.entries.map((entry) => ({
        id: `path:${entry.path}`,
        label: entry.path.split("/").at(-1) ?? entry.path,
        description: entry.path,
        action: Insert.make({
          text: `${serializeComposerFileLink(entry.path)} `,
        }),
      }))
    : [];
};

const modelItems = (model: Model, query: string): ReadonlyArray<MenuItem> =>
  Array.flatMap(modelGroups(model, query), (group) => group.models).map(
    (listing) => ({
      id: modelPickerModelKey(listing.provider, listing.modelId),
      label: listing.name,
      description: listing.provider,
      action: ChooseModel.make({
        model: { provider: listing.provider, modelId: listing.modelId },
      }),
    })
  );

const ITEMS: Readonly<
  Record<
    ComposerTriggerKind,
    (model: Model, query: string) => ReadonlyArray<MenuItem>
  >
> = {
  path: (model, query) => pathItems(model, query),
  skill: (model, query) => skillItems(model, query),
  "slash-model": (model, query) => modelItems(model, query),
  "slash-command": (model, query) => slashItems(model, query),
};

const itemsFor = (
  model: Model,
  trigger: ComposerTrigger
): ReadonlyArray<MenuItem> => ITEMS[trigger.kind](model, trigger.query);

export const menuSearchKey = (trigger: ComposerTrigger): string =>
  `${trigger.kind}:${trigger.query}`;

const NO_PROJECT_TEXT = "Choose a project to search its files.";

const menuError = (
  model: Model,
  trigger: ComposerTrigger
): Option.Option<string> => {
  if (trigger.kind !== "path") {
    return Option.none();
  }

  if (Option.isNone(targetProject(model))) {
    return Option.some(NO_PROJECT_TEXT);
  }

  return Option.isNone(model.pathSearch.pending) &&
    model.pathSearch.query === trigger.query.trim()
    ? model.pathSearch.error
    : Option.none();
};

export const menuContents = (model: Model): Option.Option<MenuContents> =>
  Option.map(model.triggerMenu, (menu) => {
    const items = itemsFor(model, menu.trigger);

    return {
      trigger: menu.trigger,
      items,
      loading:
        menu.trigger.kind === "path"
          ? Option.isSome(model.pathSearch.pending) &&
            Option.isSome(targetProject(model))
          : menu.trigger.kind !== "slash-model" && skillsPending(model),
      error: menuError(model, menu.trigger),
      activeId: resolveComposerMenuActiveItemId(
        items.map((item) => item.id),
        menu.highlighted,
        menuSearchKey(menu.trigger),
        menu.highlightedKey
      ),
    };
  });

export const MENU_LIST_ID = "composer-suggestions";

export const menuOptionId = (itemId: string): string =>
  `${MENU_LIST_ID}-${encodeURIComponent(itemId)}`;
