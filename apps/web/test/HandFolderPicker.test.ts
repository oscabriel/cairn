import type {
  HandFolderListing,
  SetHandFolderRequest,
} from "@cairn/domain/HandRequests";
import { ProjectId } from "@cairn/domain/Ids";
import { HandName, HandPath } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";

import {
  HandFolderPickerEvents,
  HandFolderPickerMessage,
  HandFolderPickerNoDeps,
} from "../src/features/machines/HandFolderPicker.ts";
import { HandFoldersNoDeps } from "../src/features/machines/HandFolders.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import {
  BrowseHandFolders,
  ClearHandFolder,
  SetHandFolder,
} from "../src/queries/HandCalls.ts";
import { AT, BRAIN_A, MAC, MAC_FOLDER } from "./Fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });

const slot = (name: string) => Locator.attr("data-slot", name);

const FIELD = HtmlLocator.role("textbox", { name: "Folder on Studio Mac" });

const BROWSE = button("Browse folders on Studio Mac");

const HOME = "/Users/me";

const GARDEN = ProjectId.make("project-garden");

const ORCHARD = ProjectId.make("project-orchard");

const props = {
  brainId: BRAIN_A,
  name: MAC,
  title: "Studio Mac",
  folders: [
    {
      projectId: GARDEN,
      projectTitle: "Garden",
      folder: MAC_FOLDER,
      isGit: false,
      branch: Option.none(),
      checkedAt: AT,
    },
  ],
  projects: [
    { projectId: GARDEN, title: "Garden", root: "/home/me/garden" },
    { projectId: ORCHARD, title: "Orchard", root: "/home/me/orchard" },
    {
      projectId: ProjectId.make("project-shed"),
      title: "Shed",
      root: "/home/me/shed",
    },
  ],
};

const listingOf = (
  path: string,
  names: ReadonlyArray<string>,
  fields: Partial<HandFolderListing> = {}
): HandFolderListing => ({
  name: MAC,
  path: HandPath.make(path),
  parent: Option.some(
    HandPath.make(path.slice(0, path.lastIndexOf("/")) || "/")
  ),
  folders: names.map((name) => ({
    name,
    path: HandPath.make(`${path}/${name}`),
    isRepo: false,
  })),
  hasMore: false,
  ...fields,
});

const refused = (code: string, detail: string) =>
  new BrainRequestFailed({
    operation: "browseHandFolders",
    reason: "refused",
    status: Option.some(409),
    code: Option.some(code),
    detail: Option.some(detail),
  });

const UNREACHABLE = refused(
  "hand_unreachable",
  "The brain cannot reach Studio Mac over SSH."
);

const askedFor = (folder?: string) => ({
  brainId: BRAIN_A,
  request: {
    name: MAC,
    ...(folder === undefined ? {} : { folder: HandPath.make(folder) }),
  },
});

interface Asked {
  readonly name: string;
  readonly folder: string | undefined;
  readonly answer: Deferred.Deferred<HandFolderListing, BrainRequestFailed>;
}

const machine = (
  asked: Array<Asked>,
  saved: Array<typeof SetHandFolderRequest.Type>
) =>
  Layer.mergeAll(
    BrowseHandFolders.toLayer(({ request }) =>
      Effect.gen(function* () {
        const answer = yield* Deferred.make<
          HandFolderListing,
          BrainRequestFailed
        >();

        asked.push({ name: request.name, folder: request.folder, answer });

        return yield* Deferred.await(answer);
      })
    ),
    SetHandFolder.toLayer(({ request }) =>
      Effect.sync(() => {
        saved.push(request);

        return {
          name: request.name,
          projectId: request.projectId,
          found: {
            folder: request.folder,
            isGit: false,
            branch: Option.none(),
          },
        };
      })
    ),
    ClearHandFolder.toLayer(() => Effect.succeed({ cleared: true } as const)),
    TestHost.layer()
  );

const playing = <A, E, R>(
  body: (
    play: Effect.Success<ReturnType<typeof makePlay>>,
    world: {
      readonly asked: ReadonlyArray<Asked>;
      readonly saved: ReadonlyArray<typeof SetHandFolderRequest.Type>;
      readonly answer: (
        at: number,
        listing: HandFolderListing
      ) => Effect.Effect<void>;
    }
  ) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    const asked: Array<Asked> = [];
    const saved: Array<typeof SetHandFolderRequest.Type> = [];

    return yield* Effect.scoped(
      Effect.gen(function* () {
        return yield* body(yield* makePlay(), {
          asked,
          saved,
          answer: (at, listing) =>
            Effect.gen(function* () {
              const request = asked[at];

              assert.isDefined(request);
              yield* Deferred.succeed(request.answer, listing);
              yield* Effect.yieldNow;
            }),
        });
      })
    ).pipe(Effect.provide(machine(asked, saved)));
  });

const makePlay = () => HtmlPlay.make(HandFoldersNoDeps, props);

const PROJECT_FIELD = HtmlLocator.role("combobox", { name: "Project" });

const LINK = button("Link a project folder on Studio Mac");

const askedIn = (
  pending: ReadonlyArray<{ readonly command: { readonly args: unknown } }>
) =>
  pending
    .map(({ command }) => command.args)
    .filter((args) => JSON.stringify(args).includes('"request"'));

describe("picking a project's folder on a hand", () => {
  it.effect(
    "goes from the home folder to a choice that only fills the draft",
    () =>
      playing((play, { asked, saved, answer }) =>
        Effect.gen(function* () {
          yield* play.click(LINK);
          yield* play.change(PROJECT_FIELD, ORCHARD);
          yield* play.click(BROWSE);
          yield* play
            .expect(slot("folder-place"))
            .toHaveText("Folders on Studio Mac");
          yield* play.expect(slot("folder-path")).toHaveText("Home folder");
          yield* play.expect(slot("folder-path")).toBeFocused();
          yield* answer(0, listingOf(HOME, ["code", "Music"]));
          yield* play.expect(slot("folder-path")).toHaveText(HOME);
          yield* play.click(button("code"));
          yield* play
            .expect(button("Use this folder"))
            .toHaveAttribute("aria-disabled", "true");
          yield* answer(1, listingOf(`${HOME}/code`, []));
          yield* play.expect(slot("folder-path")).toHaveText(`${HOME}/code`);
          yield* play.expect(slot("folder-path")).toBeFocused();
          yield* play.expect(Locator.text("No folders in here.")).toExist();
          yield* play.click(button("Up one folder"));
          yield* answer(2, listingOf(HOME, ["code"]));
          yield* play.click(button("code"));
          yield* answer(3, listingOf(`${HOME}/code`, []));
          yield* play.click(button("Use this folder"));
          yield* play.expect(slot("folder-browser")).toBeAbsent();
          yield* play.expect(BROWSE).toBeFocused();
          yield* play.expect(FIELD).toHaveValue(`${HOME}/code`);

          assert.deepStrictEqual(
            asked.map(({ folder }) => folder),
            [undefined, `${HOME}/code`, HOME, `${HOME}/code`]
          );
          assert.deepStrictEqual(saved, []);
          yield* play.click(button("Link folder"));
          assert.deepStrictEqual(saved, [
            {
              name: MAC,
              projectId: ORCHARD,
              folder: HandPath.make(`${HOME}/code`),
            },
          ]);
        })
      )
  );

  it.effect("starts at the linked folder, and sends a picked name whole", () =>
    playing((play, { asked, saved, answer }) =>
      Effect.gen(function* () {
        yield* play.click(button("Change the folder of Garden"));
        yield* play.click(BROWSE);
        assert.deepStrictEqual(
          asked.map(({ folder }) => folder),
          [MAC_FOLDER]
        );
        yield* answer(0, listingOf(`${HOME}/odd `, []));
        yield* play.click(button("Use this folder"));
        yield* play.click(button("Save folder"));
        assert.deepStrictEqual(
          saved.map(({ projectId, folder }) => [projectId, folder]),
          [[GARDEN, HandPath.make(`${HOME}/odd `)]]
        );
      })
    )
  );

  it.effect(
    "keeps the draft when closed, and never shows an answer that comes after",
    () =>
      playing((play, { asked, answer }) =>
        Effect.gen(function* () {
          yield* play.click(LINK);
          yield* play.change(PROJECT_FIELD, ORCHARD);
          yield* play.type(FIELD, "/Volumes/typed");
          yield* play.click(BROWSE);
          yield* play.click(button("Close folders"));
          yield* play.expect(BROWSE).toBeFocused();
          yield* answer(0, listingOf("/Volumes/typed", ["late"]));
          yield* play.expect(slot("folder-browser")).toBeAbsent();
          yield* play.expect(FIELD).toHaveValue("/Volumes/typed");
          yield* play.expect(PROJECT_FIELD).toHaveValue(ORCHARD);
          yield* play.type(FIELD, "/Volumes/other");
          yield* play.click(BROWSE);
          yield* play.expect(slot("folder-path")).toHaveText("/Volumes/other");
          yield* play.expect(button("late")).toBeAbsent();
          assert.deepStrictEqual(
            asked.map(({ folder }) => folder),
            ["/Volumes/typed", "/Volumes/other"]
          );
        })
      )
  );

  it.effect(
    "closes with the form it was opened from, and shows its late answer in no other",
    () =>
      playing((play, { answer }) =>
        Effect.gen(function* () {
          yield* play.click(LINK);
          yield* play.click(BROWSE);
          yield* play.click(button("Change the folder of Garden"));
          yield* play.expect(slot("folder-browser")).toBeAbsent();
          yield* play.click(BROWSE);
          yield* answer(0, listingOf(HOME, ["late"]));
          yield* play.expect(slot("folder-path")).toHaveText(MAC_FOLDER);
          yield* play.expect(button("late")).toBeAbsent();
          yield* play.expect(FIELD).toHaveValue(MAC_FOLDER);
        })
      )
  );
});

describe("saving while a hand's folders are open", () => {
  const HELD = slot("folder-held");
  const WHOLE = slot("folder-chosen");

  it.effect("never saves the earlier folder in place of the one on show", () =>
    playing((play, { saved, answer }) =>
      Effect.gen(function* () {
        const save = button("Save folder");

        yield* play.click(button("Change the folder of Garden"));
        yield* play.expect(save).toBeDisabled(false);
        yield* play.click(BROWSE);
        yield* answer(0, listingOf(`${HOME}/other`, []));
        yield* play.expect(save).toHaveAttribute("aria-disabled", "true");
        yield* play
          .expect(save)
          .toHaveAttribute("aria-describedby", "hand-folder-held-mac");
        yield* play.expect(HELD).toHaveAttribute("id", "hand-folder-held-mac");
        yield* play
          .expect(HELD)
          .toHaveText("Use a folder or close the folders before you save.");
        yield* play.submit(FIELD);
        assert.deepStrictEqual(saved, []);
        yield* play.expect(slot("folder-browser")).toExist();
        yield* play.click(button("Use this folder"));
        yield* play.expect(HELD).toBeAbsent();
        yield* play.submit(FIELD);
        assert.deepStrictEqual(
          saved.map(({ folder }) => folder),
          [HandPath.make(`${HOME}/other`)]
        );
      })
    )
  );

  it.effect(
    "holds a first link too, and lets the typed folder go once closed",
    () =>
      playing((play, { saved }) =>
        Effect.gen(function* () {
          yield* play.click(LINK);
          yield* play.change(PROJECT_FIELD, ORCHARD);
          yield* play.type(FIELD, "/Volumes/typed");
          yield* play.click(BROWSE);
          yield* play
            .expect(HELD)
            .toHaveText("Use a folder or close the folders before you link.");
          yield* play.submit(FIELD);
          assert.deepStrictEqual(saved, []);
          yield* play.click(button("Close folders"));
          yield* play.submit(FIELD);
          assert.deepStrictEqual(
            saved.map(({ folder }) => folder),
            [HandPath.make("/Volumes/typed")]
          );
        })
      )
  );

  it.effect("takes typing in the field as the way out of the folders", () =>
    playing((play, { saved, answer }) =>
      Effect.gen(function* () {
        const link = button("Link folder");

        yield* play.click(LINK);
        yield* play.change(PROJECT_FIELD, ORCHARD);
        yield* play.click(BROWSE);
        yield* play.focus(FIELD);
        yield* play.type(FIELD, "/Volumes/typed");
        yield* play.expect(slot("folder-browser")).toBeAbsent();
        yield* play.expect(HELD).toBeAbsent();
        yield* play.expect(FIELD).toBeFocused();
        yield* play.expect(PROJECT_FIELD).toHaveValue(ORCHARD);
        yield* play.expect(link).toBeDisabled(false);
        yield* answer(0, listingOf(HOME, ["late"]));
        yield* play.expect(FIELD).toHaveValue("/Volumes/typed");
        yield* play.submit(FIELD);
        assert.deepStrictEqual(
          saved.map(({ folder }) => folder),
          [HandPath.make("/Volumes/typed")]
        );
      })
    )
  );

  it.effect(
    "shows a picked path whole, and a typed one only in its field",
    () =>
      playing((play, { answer }) =>
        Effect.gen(function* () {
          const deep = `${HOME}/${"long-".repeat(20)}/garden`;

          yield* play.click(LINK);
          yield* play.type(FIELD, "/Volumes/typed");
          yield* play.expect(WHOLE).toBeAbsent();
          yield* play.click(BROWSE);
          yield* answer(0, listingOf(deep, []));
          yield* play.expect(WHOLE).toBeAbsent();
          yield* play.click(button("Use this folder"));
          yield* play.expect(WHOLE).toHaveText(deep);
          yield* play.type(FIELD, "/Volumes/typed");
          yield* play.expect(WHOLE).toBeAbsent();
        })
      )
  );

  it.effect(
    "closes on Escape with the draft kept and the form still open",
    () =>
      playing((play, { answer }) =>
        Effect.gen(function* () {
          yield* play.click(LINK);
          yield* play.change(PROJECT_FIELD, ORCHARD);
          yield* play.type(FIELD, "/Volumes/typed");
          yield* play.click(BROWSE);
          yield* answer(0, listingOf("/Volumes/typed", ["code"]));
          yield* play.press("Escape", { shift: true });
          yield* play.expectIgnored();
          yield* play.expect(slot("folder-browser")).toExist();
          yield* play.press("Escape");
          yield* play.expect(slot("folder-browser")).toBeAbsent();
          yield* play.expect(BROWSE).toBeFocused();
          yield* play.expect(slot("folder-form")).toExist();
          yield* play.expect(FIELD).toHaveValue("/Volumes/typed");
          yield* play.expect(PROJECT_FIELD).toHaveValue(ORCHARD);
        })
      )
  );
});

const TwoHands = Html.component({
  name: "TwoHands",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Nothing: {} }),
}).make({
  init: () => ({}),
  update: { Nothing: ($) => $.model },
  view: (h) =>
    h.div.children(
      HandFoldersNoDeps(h, { key: "mac", props }),
      HandFoldersNoDeps(h, {
        key: "shed",
        props: { ...props, name: HandName.make("shed"), title: "Shed" },
      })
    ),
});

describe("two hands' folders open at once", () => {
  it.effect("lets each finish its own request", () =>
    Effect.gen(function* () {
      const asked: Array<Asked> = [];
      const answerAs = (at: number, listing: HandFolderListing) =>
        Effect.gen(function* () {
          const request = asked[at];

          assert.isDefined(request);
          yield* Deferred.succeed(request.answer, listing);
          yield* Effect.yieldNow;
        });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(TwoHands, {});

          yield* play.click(LINK);
          yield* play.click(button("Link a project folder on Shed"));
          yield* play.click(BROWSE);
          yield* play.click(button("Browse folders on Shed"));
          assert.deepStrictEqual(
            asked.map(({ name }) => name),
            ["mac", "shed"]
          );
          yield* answerAs(0, listingOf(HOME, ["on-mac"]));
          yield* play.expect(button("on-mac")).toExist();
          yield* play.expect(button("on-shed")).toBeAbsent();
          yield* answerAs(1, listingOf("/home/shed", ["on-shed"]));
          yield* play.expect(button("on-shed")).toExist();
          yield* play.expect(button("on-mac")).toExist();
          yield* play.expect(Locator.attr("aria-busy", "true")).toBeAbsent();
        })
      ).pipe(Effect.provide(machine(asked, [])));
    })
  );
});

const picker = (start: Option.Option<string> = Option.none()) =>
  HtmlScene.make(HandFolderPickerNoDeps, {
    brainId: BRAIN_A,
    name: MAC,
    title: "Studio Mac",
    start: Option.map(start, (folder) => HandPath.make(folder)),
  });

describe("a hand's folders when the machine does not play along", () => {
  it.effect("shows only the answer to the last folder asked for", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(HandFolderPickerNoDeps, {
        brainId: BRAIN_A,
        name: MAC,
        title: "Studio Mac",
        start: Option.none(),
      });

      story
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(BrowseHandFolders, listingOf(HOME, ["code", "Music"]))
        .send(
          HandFolderPickerMessage.Opened({
            folder: Option.some(HandPath.make(`${HOME}/code`)),
          })
        )
        .keepPending(BrowseHandFolders)
        .send(
          HandFolderPickerMessage.Opened({
            folder: Option.some(HandPath.make(`${HOME}/Music`)),
          })
        )
        .keepPending(BrowseHandFolders)
        .send(
          HandFolderPickerMessage.Listed({
            request: 1,
            listing: listingOf(`${HOME}/code`, []),
          })
        )
        .keepPending(BrowseHandFolders)
        .send(
          HandFolderPickerMessage.Refused({
            request: 1,
            reason: "late",
            isAboutFolder: true,
          })
        );

      assert.strictEqual(
        Option.getOrThrow(story.model.listing).path,
        HandPath.make(HOME)
      );
      assert.deepStrictEqual(story.model.problem, Option.none());
      story
        .resolve(BrowseHandFolders, listingOf(`${HOME}/Music`, []))
        .resolve(HtmlCommand.Focus, { found: true });
      assert.strictEqual(
        Option.getOrThrow(story.model.listing).path,
        HandPath.make(`${HOME}/Music`)
      );
    })
  );

  it.effect(
    "opens the home folder when the typed one is not there, and says so",
    () =>
      Effect.gen(function* () {
        const s = yield* picker(Option.some("/Users/me/gone"));

        s.resolve(HtmlCommand.Focus, { found: true }).fail(
          BrowseHandFolders,
          refused(
            "folder_missing",
            "Studio Mac has no folder at /Users/me/gone."
          )
        );
        assert.deepStrictEqual(askedIn(s.pending), [askedFor()]);
        s.resolve(BrowseHandFolders, listingOf(HOME, ["code"]))
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "Studio Mac has no folder at /Users/me/gone. Showing the home folder instead."
          )
          .expect(slot("folder-path"))
          .toHaveText(HOME)
          .expect(button("Try again"))
          .toBeAbsent();
      })
  );

  it.effect("tries the home folder again when that is what failed", () =>
    Effect.gen(function* () {
      const s = yield* picker(Option.some("/Users/me/gone"));

      s.resolve(HtmlCommand.Focus, { found: true })
        .fail(
          BrowseHandFolders,
          refused("folder_missing", "Studio Mac has no folder there.")
        )
        .fail(BrowseHandFolders, UNREACHABLE)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain cannot reach Studio Mac over SSH.")
        .click(button("Try again"));
      assert.deepStrictEqual(askedIn(s.pending), [askedFor()]);
      s.resolve(HtmlCommand.Focus, { found: true })
        .resolve(BrowseHandFolders, listingOf(HOME, ["code"]))
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
        .expect(button("Try again"))
        .toBeAbsent()
        .expect(slot("folder-path"))
        .toHaveText(HOME);
    })
  );

  it.effect(
    "stays where it was when a folder may not be read, and goes on from there",
    () =>
      Effect.gen(function* () {
        const s = yield* picker();

        s.resolve(HtmlCommand.Focus, { found: true })
          .resolve(BrowseHandFolders, listingOf(HOME, ["Documents", "code"]))
          .click(button("Documents"))
          .fail(
            BrowseHandFolders,
            refused(
              "folder_unreadable",
              "Studio Mac does not let the brain read /Users/me/Documents."
            )
          )
          .expect(HtmlLocator.role("alert"))
          .toHaveText(/does not let the brain read/u)
          .expect(slot("folder-path"))
          .toHaveText(HOME)
          .click(button("Up one folder"))
          .expect(HtmlLocator.role("alert"))
          .toBeAbsent();
        assert.deepStrictEqual(askedIn(s.pending), [askedFor("/Users")]);
        s.resolve(BrowseHandFolders, listingOf("/Users", ["me"])).resolve(
          HtmlCommand.Focus,
          { found: true }
        );
      })
  );

  it.effect("tries the same folder again once the machine answers", () =>
    Effect.gen(function* () {
      const s = yield* picker(Option.some("/Users/me/code"));

      s.resolve(HtmlCommand.Focus, { found: true })
        .fail(BrowseHandFolders, UNREACHABLE)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain cannot reach Studio Mac over SSH.")
        .expect(button("Use this folder"))
        .toHaveAttribute("aria-disabled", "true")
        .click(button("Try again"));
      assert.deepStrictEqual(askedIn(s.pending), [askedFor("/Users/me/code")]);
      s.resolve(HtmlCommand.Focus, { found: true })
        .resolve(BrowseHandFolders, listingOf("/Users/me/code", ["garden"]))
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
        .expect(button("Try again"))
        .toBeAbsent()
        .click(button("Use this folder"))
        .emitted(
          HandFolderPickerEvents.Picked({
            folder: HandPath.make("/Users/me/code"),
          })
        );
    })
  );

  it.effect("says a very large folder is not shown whole", () =>
    Effect.gen(function* () {
      const s = yield* picker();

      s.resolve(HtmlCommand.Focus, { found: true })
        .resolve(
          BrowseHandFolders,
          listingOf(HOME, ["a", "b"], { hasMore: true })
        )
        .expect(slot("folder-note"))
        .toHaveText(
          "Only 2 of the folders in here are shown. Type the path above to reach another."
        );
    })
  );
});
