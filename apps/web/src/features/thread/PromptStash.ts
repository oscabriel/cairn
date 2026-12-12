import { BrainId } from "@cairn/domain/Ids";
import { Effect, Function, Option, Schema } from "effect";
import { Command } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Menu as KitMenu } from "effect/ui/kit";

import {
  Draft,
  DraftStore,
  HeldDraft,
  StashEntry,
  StashNotSaved,
} from "../../domain/DraftStore.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_HEIGHT,
  MEASURED,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import {
  MENU_POPUP_CLASS,
  MENU_POSITIONER_CLASS,
  menuItemClass,
} from "../../kit/Menu.ts";

export class StashDraft extends Command.Service<StashDraft>()(
  "cairn/web/StashDraft",
  {
    args: { scope: Schema.String, brainId: BrainId, draft: Draft },
    success: StashEntry,
    error: StashNotSaved,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const drafts = yield* DraftStore;

      return ({ scope, brainId, draft }) => drafts.stash(scope, brainId, draft);
    })
  );
}

export class UnstashDraft extends Command.Service<UnstashDraft>()(
  "cairn/web/UnstashDraft",
  {
    args: { id: Schema.String, scope: Schema.String, held: HeldDraft },
    success: Schema.Option(StashEntry),
    error: StashNotSaved,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const drafts = yield* DraftStore;

      return ({ id, scope, held }) => drafts.unstash(id, scope, held);
    })
  );
}

const attachmentWords = (count: number): string =>
  `${String(count)} ${count === 1 ? "attachment" : "attachments"}`;

export const stashLabelOf = (entry: StashEntry): string => {
  const firstLine = entry.text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line !== "");

  return Option.getOrElse(Option.fromUndefinedOr(firstLine), () =>
    attachmentWords(entry.attachments.length)
  );
};

export const stashEmptyText = (keyText: Option.Option<string>): string =>
  Option.match(keyText, {
    onNone: () => "Nothing is stashed.",
    onSome: (key) =>
      `Nothing is stashed. ${key} stashes the draft you are writing.`,
  });

export const stashMenuTitle = (keyText: Option.Option<string>): string =>
  Option.match(keyText, {
    onNone: () => "Stashed prompts",
    onSome: (key) => `Stashed prompts (${key} on an empty composer)`,
  });

export const STASH_BUSY_TEXT =
  "The draft has uploads in flight. Stash it once they finish.";

export const STASH_UNSENT_TEXT =
  "A file in the draft did not upload. Remove it, then stash the draft.";

export const STASH_ELSEWHERE_TEXT =
  "That prompt's files are on another brain, so it stays in the stash. Pick it from a thread on that brain.";

export const STASH_GONE_TEXT =
  "That prompt is no longer in the stash. Another tab may have taken it.";

export const isFromOtherBrain = (
  entry: StashEntry,
  brainId: BrainId
): boolean => entry.brainId !== brainId && entry.attachments.length > 0;

export interface StashMenuInput<Msg> {
  readonly scope: string;
  readonly brainId: BrainId;
  readonly entries: ReadonlyArray<StashEntry>;
  readonly open: boolean;
  readonly byKey: boolean;
  readonly keyText: Option.Option<string>;
  readonly onOpenChange: (open: boolean) => Msg;
  readonly onPick: (id: string) => Msg;
}

export const stashMenu = <Msg>(h: Html.H<Msg>, input: StashMenuInput<Msg>) =>
  input.entries.length > 0 &&
  KitMenu(h, {
    key: `stash:${input.scope}`,
    props: {
      open: input.open,
      items: input.entries.map((entry) => ({
        value: entry.id,
        label: stashLabelOf(entry),
        disabled: false,
      })),
      side: "top",
      align: "start",
      ...(input.byKey ? { openMethod: "keyboard" as const } : {}),
    },
    onEmit: {
      RequestedOpen: () => input.onOpenChange(true),
      RequestedClose: () => input.onOpenChange(false),
      Picked: ({ value }) => input.onPick(value),
      Highlighted: Function.constUndefined,
      RequestedQuery: Function.constUndefined,
      Settled: Function.constUndefined,
    },
    view: (menu) =>
      h.div.class("contents").children(
        menu
          .trigger({
            element: h.button.attrs({
              type: "button",
              "data-slot": "stash",
              "aria-label": `Stashed prompts: ${String(input.entries.length)}`,
              title: stashMenuTitle(input.keyText),
            }),
          })
          .class(
            classNames(
              "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-small) px-1.5 text-ink-2 hover:bg-select-1 hover:text-ink-1 data-popup-open:bg-select-2 data-popup-open:text-ink-1",
              TYPE.small,
              WEIGHT_MEDIUM,
              MEASURED,
              FOCUS_RING,
              FEEDBACK_MOTION,
              HIT_HEIGHT
            )
          )
          .children(
            Icon(h, "MessageSquareDashed", "small"),
            h.span.children(String(input.entries.length))
          ),
        menu
          .positioner(h.div)
          .class(MENU_POSITIONER_CLASS)
          .children(
            menu
              .popup(h.div)
              .attrs({
                "data-slot": "stash-menu",
                "aria-label": "Stashed prompts",
              })
              .class(
                MENU_POPUP_CLASS,
                "max-h-[min(24rem,60dvh)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto"
              )
              .children(
                input.entries.map((entry) =>
                  menu
                    .item({ element: h.div, value: entry.id })
                    .class(menuItemClass(false), "items-start")
                    .children(
                      h.span
                        .class("flex min-w-0 flex-1 flex-col gap-0.5")
                        .children(
                          h.span
                            .class("truncate text-ink-1")
                            .children(stashLabelOf(entry)),
                          entry.attachments.length > 0 &&
                            (entry.text.trim() !== "" ||
                              isFromOtherBrain(entry, input.brainId)) &&
                            h.span
                              .attr("data-slot", "stash-attachments")
                              .class("text-ink-3", TYPE.small)
                              .children(
                                isFromOtherBrain(entry, input.brainId)
                                  ? "Files on another brain"
                                  : attachmentWords(entry.attachments.length)
                              )
                        )
                    )
                )
              )
          )
      ),
  });
