// Scene tests for the shell's overlays on the sheet (U-12): over the page, the refresh
// confirm, the rename and remove dialog and the add-project picker are each a modal dialog named by
// its title (an alert dialog for what nothing undoes), which takes focus on the control it names
// (its `autofocus`, else its first control) whenever its chunk arrives, and whose Close, scrim and
// Escape come back as the overlay's own Cancel; the dialog's other news changes nothing.

import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Dialog, DialogEvents } from "effect/ui/kit";
import type { DialogDismissReason } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { addProjectPicker } from "./AddProject.ts";
import { manageDialog } from "./ManageDialog.ts";
import { FolderListing, ManageAction } from "./Model.ts";
import { refreshConfirm } from "./Refresh.ts";
import { runDrawn, WORDS } from "./ShellTestKit.ts";
import type { DrawnScene } from "./ShellTestKit.ts";

const PROJECT = ProjectId.make("prj_cairn");

/** The popup `id` names, as the kit's `Dialog` draws it. */
const popup = (id: string) =>
  Locator.and(Locator.tag("div"), Locator.attr("id", id));

/** The kit dialog keyed `key` asks to close for each of `reasons`, then reports it settled. */
const closeFrom = (
  scene: DrawnScene,
  key: string,
  reasons: ReadonlyArray<DialogDismissReason>
): DrawnScene => {
  for (const reason of reasons) {
    scene.childEmit(Dialog, key, DialogEvents.RequestedClose({ reason }));
  }

  return scene
    .childEmit(Dialog, key, DialogEvents.RequestedOpen({ triggerId: null }))
    .childEmit(Dialog, key, DialogEvents.Settled({ open: true }));
};

/** The rename or remove dialog open on `action`, with the project's name typed. */
const open = (action: ManageAction) =>
  Option.some({
    action,
    text: "cairn",
    isSending: false,
    failure: Option.none(),
  });

describe("the shell's overlays over the page", () => {
  it("asks for a refresh in an alert dialog whose field takes focus, and cancels from Close and the scrim", () => {
    runDrawn(
      (h) => [
        refreshConfirm(
          h,
          Option.some({
            projectId: PROJECT,
            replaces: ThreadId.make("019a0000-0000-7000-8000-000000000001"),
            text: "",
            isSending: false,
            failure: Option.none(),
          }),
          "cairn",
          "viewport"
        ),
      ],
      (scene) => {
        scene
          .expect(popup("refresh-confirm"))
          .toHaveAttributes({ role: "alertdialog", "aria-modal": "true" })
          .expect(
            HtmlLocator.role("heading", {
              name: "Refresh cairn's project thread?",
            })
          )
          .toExist()
          .expect(Locator.attr("id", "refresh-text"))
          .toHaveAttribute("autofocus")
          .expect(Locator.attr("data-slot", "sheet-scrim"))
          .toExist();

        closeFrom(scene, "refresh-confirm", ["close-press", "outside-press"])
          .click(Locator.testId("refresh-confirm-cancel"))
          .expect(WORDS)
          .toHaveText(
            "ClickedCancelRefresh,ClickedCancelRefresh,ClickedCancelRefresh"
          );

        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("renames in a dialog whose name field takes focus, and removes in an alert dialog that focuses Cancel", () => {
    const names = { name: "cairn", folder: "/home/u/cairn" };

    runDrawn(
      (h) => [
        manageDialog(
          h,
          open(ManageAction.RenameProject({ projectId: PROJECT })),
          names,
          "viewport"
        ),
      ],
      (scene) => {
        scene
          .expect(popup("manage-dialog"))
          .toHaveAttribute("role", "dialog")
          .expect(Locator.attr("id", "manage-text"))
          .toHaveAttribute("autofocus");

        closeFrom(scene, "manage-dialog", ["escape-key"])
          .expect(WORDS)
          .toHaveText("ClickedCancelManage");
      }
    );

    runDrawn(
      (h) => [
        manageDialog(
          h,
          open(ManageAction.RemoveProject({ projectId: PROJECT })),
          names,
          "viewport"
        ),
      ],
      (scene) => {
        scene
          .expect(popup("manage-dialog"))
          .toHaveAttribute("role", "alertdialog")
          .expect(Locator.attr("id", "manage-text-cancel"))
          .toHaveAttribute("autofocus");

        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("picks a folder in a dialog that focuses its first control, not its field, and lists folders as rows", () => {
    runDrawn(
      (h) => [
        addProjectPicker(
          h,
          Option.some({
            folder: "",
            listing: FolderListing.Loaded({
              result: {
                path: "/home/u",
                parent: Option.none(),
                entries: [
                  { name: "cairn", path: "/home/u/cairn", isGitRepo: true },
                ],
              },
            }),
            request: 1,
            home: Option.some("/home/u"),
            adding: Option.none(),
            failure: Option.none(),
          }),
          "viewport"
        ),
      ],
      (scene) => {
        scene
          .expect(HtmlLocator.role("heading", { name: "Add project" }))
          .toExist()
          .expect(Locator.attr("autofocus"))
          .toBeAbsent()
          .expect(Locator.attr("data-slot", "row"))
          .toExist()
          .click(Locator.testId("add-project-entry"));

        closeFrom(scene, "add-project", ["outside-press"])
          .expect(WORDS)
          .toHaveText("ClickedBrowseFolder,ClickedCancelAddProject");

        assert.lengthOf(scene.pending, 0);
      }
    );
  });
});
