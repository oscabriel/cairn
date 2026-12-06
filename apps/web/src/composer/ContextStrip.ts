// The composer's context strip (plan look track L7): where the thread runs and on which
// branch, at the end of the box's status line, as quiet text with its glyphs. On a phone the line
// has no room for both in words: a draft's workspace keeps its glyph (it is still a control) and a
// started thread's is left off, and the branch stays. The facts and the choices are classic's
// (`hero/ContextStripView.ts`, over `hero/ContextStrip.ts`): for a draft in a repository the
// workspace and the base branch, both changeable; for a started thread the same facts, locked;
// nothing for a scratch draft or a thread the shell does not know.

import { Option } from "effect";
import type { Html } from "effect/ui/html";

import {
  resolveBranchLabel,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
} from "../hero/ContextStrip.ts";
import type { Child } from "../ui/Child.ts";
import { Folder, GitBranch } from "../ui/Phosphor.ts";
import {
  CONTEXT_CONTROL_CLASS,
  CONTEXT_FACT_CLASS,
  CONTEXT_STRIP_CLASS,
} from "./Classes.ts";
import { activeDraft, draftProject, isDraftTarget } from "./Drafts.ts";
import { icon } from "./Icon.ts";
import { Message } from "./Message.ts";
import { Popover } from "./Model.ts";
import type { Model } from "./Model.ts";

type H = Html.H<Message>;

/** The data attributes a strip control or fact carries, by name. */
type DataAttributes = Readonly<Record<string, string>>;

const label = (
  h: H,
  text: string,
  className = "min-w-0 max-w-60 truncate max-sm:max-w-28"
) => h.span.attr("data-composer-label", "true").class(className).children(text);

/** A draft's workspace label: read out on a phone, where only its glyph is drawn. */
const WORKSPACE_LABEL_CLASS = "min-w-0 max-w-60 truncate max-sm:sr-only";

const isOpen = (model: Model, tag: Popover["_tag"]): boolean =>
  Option.exists(model.popover, (popover) => popover._tag === tag);

/** A strip control: a button that opens its menu. */
const control = (
  h: H,
  ariaLabel: string,
  open: { readonly message: Message; readonly expanded: boolean },
  children: ReadonlyArray<Child<Message>>,
  attributes: DataAttributes
) =>
  h.button
    .attrs({
      type: "button",
      "aria-label": ariaLabel,
      ...attributes,
      "aria-expanded": open.expanded ? "true" : "false",
    })
    .on("click", () => open.message)
    .class(CONTEXT_CONTROL_CLASS)
    .children(...children);

/**
 * A started thread's fact (its workspace, its branch): words with their glyph, not a control,
 * since nothing about a running thread's place can change from here.
 */
const fact = (
  h: H,
  title: string,
  children: ReadonlyArray<Child<Message>>,
  attributes: DataAttributes
) =>
  h.span
    .attrs({ ...attributes, title })
    .class(CONTEXT_FACT_CLASS)
    .children(...children);

const strip = (
  h: H,
  locked: boolean,
  children: ReadonlyArray<Child<Message>>
) =>
  h.div
    .attrs({
      "data-slot": "composer-context-strip",
      "data-locked": locked ? "true" : undefined,
      "data-testid": "composer-context-strip",
    })
    .class(CONTEXT_STRIP_CLASS)
    .children(...children);

/** The strip for the composer's target; none for a scratch draft or an unknown thread. */
export const contextStripView = (model: Model, h: H): Child<Message> => {
  if (isDraftTarget(model)) {
    const project = Option.filter(
      draftProject(model),
      (current) => current.kind === "folder"
    );

    if (Option.isNone(project)) {
      return null;
    }

    const draft = activeDraft(model);

    const branch = resolveBranchLabel(
      draft.baseBranch,
      Option.flatMap(model.branches, ({ result }) => result.current)
    );

    return strip(h, false, [
      control(
        h,
        "Workspace",
        {
          message: Message.OpenedPopover({ popover: Popover.EnvMode() }),
          expanded: isOpen(model, "EnvMode"),
        },
        [
          icon(h, Folder, "folder", ""),
          label(h, resolveEnvModeLabel(draft.envMode), WORKSPACE_LABEL_CLASS),
        ],
        { "data-composer-context-control": "true" }
      ),
      control(
        h,
        "Base branch",
        {
          message: Message.OpenedPopover({
            popover: Popover.Branch({ query: "" }),
          }),
          expanded: isOpen(model, "Branch"),
        },
        [
          icon(h, GitBranch, "git-branch", ""),
          label(
            h,
            Option.getOrElse(branch, () => "Branch")
          ),
        ],
        { "data-slot": "combobox-trigger" }
      ),
    ]);
  }

  return Option.match(model.context.thread, {
    onNone: () => null,
    onSome: (thread) =>
      strip(h, true, [
        fact(
          h,
          "Workspace",
          [
            icon(h, Folder, "folder", ""),
            label(h, resolveLockedWorkspaceLabel(thread.worktreePath, "local")),
          ],
          {
            "data-composer-context-control": "true",
            "data-composer-context-fact": "workspace",
          }
        ),
        ...Option.match(thread.branch, {
          onNone: () => [],
          onSome: (name) => [
            fact(
              h,
              "Branch",
              [icon(h, GitBranch, "git-branch", ""), label(h, name)],
              { "data-slot": "combobox-trigger" }
            ),
          ],
        }),
      ]),
  });
};
