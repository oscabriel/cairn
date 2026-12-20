import { AccountId, BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { ModelSpec, NonNegativeInt, Title } from "@cairn/domain/Types";
import type {
  ProjectRow,
  ShellSidebar,
  SidebarProject,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option, Queue } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { App, AppMessage } from "../src/App.ts";
import { BrainCatalog, formatPairingUri } from "../src/domain/BrainCatalog.ts";
import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import {
  AddBrainDialogEvents,
  AddBrainDialogNoDeps,
} from "../src/features/brains/AddBrainDialog.ts";
import type { BrainLine } from "../src/features/brains/BrainSwitcher.ts";
import {
  BrainBubble,
  BrainBubbleEvents,
  BrainBubbleNoDeps,
  brainInitials,
  BrainSwitcherEvents,
  BrainSwitcherNoDeps,
} from "../src/features/brains/BrainSwitcher.ts";
import {
  PairFormEvents,
  PairFormNoDeps,
} from "../src/features/brains/PairForm.ts";
import {
  OnboardingEvents,
  OnboardingWizardNoDeps,
} from "../src/features/onboarding/OnboardingWizard.ts";
import {
  AddProjectEvents,
  AddProjectFormForBrain,
  AddProjectFormNoDeps,
} from "../src/features/projects/AddProjectForm.ts";
import {
  ProviderConnectEvents,
  ProviderConnectFormNoDeps,
} from "../src/features/providers/ProviderConnectForm.ts";
import {
  ShellFrame,
  ShellFrameEvents,
  ShellFrameNoDeps,
} from "../src/features/shell/ShellFrame.ts";
import { DelayedStatus } from "../src/kit/DelayedStatus.ts";
import { BrainClock } from "../src/queries/BrainClock.ts";
import {
  BrowseFolders,
  CloneRepo,
  ConnectBrains,
  CreateRepo,
  PairBrain,
  ProbeBrain,
  SelectBrain,
} from "../src/queries/BrainCommands.ts";
import type { BrainProbe } from "../src/queries/BrainCommands.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import type { FolderListing } from "../src/queries/BrainWire.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  LoadClient,
  MintId,
  NavigateTo,
} from "../src/queries/ClientCommands.ts";
import { ConnectionSupervisor } from "../src/queries/ConnectionSupervisor.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";
import {
  AT,
  BRAIN_A,
  BRAIN_B,
  brainSettings,
  KIMI,
  launchModelOf,
  RECEIPT,
  SONNET,
  viewOf,
} from "./Fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const textbox = (name: string) => HtmlLocator.role("textbox", { name });
const slot = (name: string) => Locator.attr("data-slot", name);

const lineOf = (
  brainId: BrainId,
  name: string,
  state: BrainLine["state"] = "live",
  generation = 1
): BrainLine => ({
  brainId,
  name,
  url: `https://${name.toLowerCase()}.example`,
  state,
  problem:
    state === "reconnecting" ? Option.some("unreachable") : Option.none(),
  generation,
});

const BRAIN_C = BrainId.make("brain-shed");

const ATTIC = lineOf(BRAIN_A, "Attic");
const CELLAR = lineOf(BRAIN_B, "Cellar");

const probeOf = (
  url: string,
  code: Option.Option<string>,
  authMode = "device"
): BrainProbe => ({
  url: urlOf(url),
  code,
  expectedBrainId: Option.none(),
  descriptor: {
    brainId: BRAIN_B,
    name: "Cellar",
    protocolVersion: 3,
    authMode,
    authModes: [authMode],
    pairingEnabled: true,
    version: "0.0.0-test",
  },
});

const listingOf = (
  folder: string,
  parent: Option.Option<string>,
  children: ReadonlyArray<readonly [name: string, isRepo: boolean]>
): FolderListing => ({
  path: folder,
  parent,
  folders: children.map(([name, isRepo]) => ({
    name,
    path: `${folder}/${name}`,
    isRepo,
  })),
});

const UNREADABLE_ROOT = new BrainRequestFailed({
  operation: "listFolders",
  reason: "refused",
  status: Option.some(409),
  code: Option.some("folder_unreadable"),
  detail: Option.some("The brain cannot read /root."),
});

describe("the first-run wizard", () => {
  it.effect("pairs, connects a provider, adds a project and finishes", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OnboardingWizardNoDeps, {
        brains: [],
        pageAddress: Option.none(),
      });
      const garden = ProjectId.make("project-garden");

      s.expect(Locator.text("Step 1 of 3"))
        .toExist()
        .expect(HtmlLocator.role("heading", { name: "Connect your brain" }))
        .toExist()
        .childEmit(
          PairFormNoDeps,
          "onboarding-pair",
          PairFormEvents.Paired({ brainId: BRAIN_A, name: "Attic" })
        )
        .expect(Locator.text("Step 2 of 3"))
        .toExist()
        .expect(
          Locator.text(
            "Attic is paired. Give it a model to think with, or skip and connect one later in Settings."
          )
        )
        .toExist()
        .childEmit(
          ProviderConnectFormNoDeps,
          `onboarding-provider:${BRAIN_A}`,
          ProviderConnectEvents.Connected({
            accountId: AccountId.make("account-go"),
            problem: Option.some("The endpoint did not answer."),
          })
        )
        .expect(Locator.text("Step 2 of 3"))
        .toExist()
        .childEmit(
          ProviderConnectFormNoDeps,
          `onboarding-provider:${BRAIN_A}`,
          ProviderConnectEvents.Connected({
            accountId: AccountId.make("account-go"),
            problem: Option.none(),
          })
        )
        .expect(Locator.text("Step 3 of 3"))
        .toExist()
        .expect(Locator.text("Attic: Connecting"))
        .toExist()
        .props({ brains: [ATTIC], pageAddress: Option.none() })
        .expect(Locator.text("Attic: Connecting"))
        .toBeAbsent()
        .childEmit(
          AddProjectFormForBrain,
          `onboarding-project:${BRAIN_A}:1`,
          AddProjectEvents.Added({ projectId: garden })
        )
        .emitted(
          OnboardingEvents.Finished({
            brainId: BRAIN_A,
            projectId: Option.some(garden),
          })
        );
    })
  );

  it.effect("lets every optional step be skipped", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OnboardingWizardNoDeps, {
        brains: [ATTIC],
        pageAddress: Option.none(),
      });

      s.childEmit(
        PairFormNoDeps,
        "onboarding-pair",
        PairFormEvents.Paired({ brainId: BRAIN_A, name: "Attic" })
      )
        .click(button("Skip for now"))
        .expect(Locator.text("Step 3 of 3"))
        .toExist()
        .click(button("Skip and open Cairn"))
        .emitted(
          OnboardingEvents.Finished({
            brainId: BRAIN_A,
            projectId: Option.none(),
          })
        );
    })
  );
});

describe("pairing a brain", () => {
  it.effect("starts with the address it is handed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairFormNoDeps, {
        submitLabel: "Pair",
        suggested: Option.some("https://cellar.example"),
      });

      s.expect(textbox("Brain address"))
        .toHaveValue("https://cellar.example")
        .click(button("Find brain"))
        .expectExact(ProbeBrain);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        address: "https://cellar.example",
      });

      s.resolve(ProbeBrain, probeOf("https://cellar.example", Option.none()))
        .expect(slot("brain-probe"))
        .toExist();
    })
  );

  it.effect("finds a brain by address, then pairs with its code", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairFormNoDeps, {
        submitLabel: "Pair",
        suggested: Option.none(),
      });

      s.click(button("Find brain"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Enter the brain's address or paste a pairing link.")
        .type(textbox("Brain address"), "https://cellar.example")
        .click(button("Find brain"))
        .expectExact(ProbeBrain);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        address: "https://cellar.example",
      });

      s.resolve(ProbeBrain, probeOf("https://cellar.example", Option.none()))
        .expect(slot("brain-probe"))
        .toHaveText(
          `NameCellarBrain id${BRAIN_B}Addresshttps://cellar.exampleSign indevice`
        )
        .expect(slot("pair-access"))
        .toHaveText(
          "Pairing gives this browser full access to Cellar: every thread and file, terminals, and pairing or revoking devices. Browsers that support device keys keep this sign-in tied to this browser. Other browsers store a bearer token."
        )
        .expect(textbox("Pairing code"))
        .toHaveValue("")
        .click(button("Pair"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "Enter the pairing code the brain shows under Settings, Devices."
        )
        .type(textbox("Pairing code"), "CELLAR-1")
        .click(button("Pair"))
        .expectExact(PairBrain);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        url: urlOf("https://cellar.example"),
        code: "CELLAR-1",
        label: "Web browser",
      });

      s.resolve(PairBrain, { brainId: BRAIN_B, name: "Cellar", state: "live" })
        .emitted(PairFormEvents.Paired({ brainId: BRAIN_B, name: "Cellar" }))
        .expect(textbox("Brain address"))
        .toHaveValue("");
    })
  );

  it.effect("finds and pairs when Enter is pressed in a field", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairFormNoDeps, {
        submitLabel: "Pair",
        suggested: Option.none(),
      });

      s.type(textbox("Brain address"), "https://cellar.example")
        .submit(textbox("Brain address"))
        .expectExact(ProbeBrain);

      s.resolve(ProbeBrain, probeOf("https://cellar.example", Option.none()))
        .type(textbox("Pairing code"), "CELLAR-1")
        .submit(textbox("Pairing code"))
        .expectExact(PairBrain);

      s.resolve(PairBrain, {
        brainId: BRAIN_B,
        name: "Cellar",
        state: "live",
      }).emitted(PairFormEvents.Paired({ brainId: BRAIN_B, name: "Cellar" }));
    })
  );

  it.effect("adds a project when Enter is pressed in a field", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AddProjectFormNoDeps, {
        brainId: BRAIN_A,
        submitLabel: "Add project",
      });

      s.type(textbox("Project name"), "Garden")
        .type(textbox("Folder on the brain"), "/srv/garden")
        .submit(textbox("Folder on the brain"))
        .expectExact(MintId)
        .resolve(MintId, "project-garden")
        .expectExact(CairnUi.AddProject)
        .resolve(CairnUi.AddProject, RECEIPT)
        .emitted(
          AddProjectEvents.Added({
            projectId: ProjectId.make("project-garden"),
          })
        );
    })
  );

  it.effect("browses the brain's folders and adds the one it opens", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AddProjectFormNoDeps, {
        brainId: BRAIN_A,
        submitLabel: "Add project",
      });

      s.click(button("Browse")).expectExact(BrowseFolders);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        folder: Option.none(),
      });

      s.resolve(
        BrowseFolders,
        listingOf("/home/me", Option.some("/home"), [["code", false]])
      )
        .expect(slot("folder-path"))
        .toHaveText("/home/me")
        .click(button("code"))
        .expectExact(BrowseFolders);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        folder: Option.some("/home/me/code"),
      });

      s.resolve(
        BrowseFolders,
        listingOf("/home/me/code", Option.some("/home/me"), [["garden", true]])
      )
        .expectExact(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: true })
        .click(button("garden, git repo"))
        .resolve(
          BrowseFolders,
          listingOf("/home/me/code/garden", Option.some("/home/me/code"), [])
        )
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.text("No folders in here."))
        .toExist()
        .click(button("Use this folder"))
        .expect(slot("folder-browser"))
        .toBeAbsent()
        .expect(textbox("Folder on the brain"))
        .toHaveValue("/home/me/code/garden")
        .expect(textbox("Project name"))
        .toHaveValue("garden")
        .submit(textbox("Folder on the brain"))
        .expectExact(MintId)
        .resolve(MintId, "project-garden")
        .expectExact(CairnUi.AddProject);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          projectId: ProjectId.make("project-garden"),
          title: "garden",
          root: "/home/me/code/garden",
          isScratch: false,
        },
      });

      s.resolve(CairnUi.AddProject, RECEIPT).emitted(
        AddProjectEvents.Added({
          projectId: ProjectId.make("project-garden"),
        })
      );
    })
  );

  it.effect(
    "starts browsing at the typed folder, keeps a typed name and says what the brain cannot read",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AddProjectFormNoDeps, {
          brainId: BRAIN_A,
          submitLabel: "Add project",
        });

        s.type(textbox("Project name"), "Plot")
          .type(textbox("Folder on the brain"), "/srv/gard")
          .click(button("Browse"))
          .expectExact(BrowseFolders);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          folder: Option.some("/srv/gard"),
        });

        s.resolve(
          BrowseFolders,
          listingOf("/srv", Option.some("/"), [["vault", false]])
        )
          .click(button("vault"))
          .fail(
            BrowseFolders,
            new BrainRequestFailed({
              operation: "listFolders",
              reason: "refused",
              status: Option.some(409),
              code: Option.some("folder_unreadable"),
              detail: Option.some("The brain cannot read /srv/vault."),
            })
          )
          .expect(HtmlLocator.role("alert"))
          .toHaveText("The brain cannot read /srv/vault.")
          .expect(slot("folder-path"))
          .toHaveText("/srv")
          .click(button("Use this folder"))
          .expect(textbox("Folder on the brain"))
          .toHaveValue("/srv")
          .expect(textbox("Project name"))
          .toHaveValue("Plot");
      })
  );

  it.effect("opens the home folder when the typed folder cannot be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AddProjectFormNoDeps, {
        brainId: BRAIN_A,
        submitLabel: "Add project",
      });

      s.type(textbox("Folder on the brain"), "/root/plot")
        .click(button("Browse"))
        .fail(BrowseFolders, UNREADABLE_ROOT)
        .expectExact(BrowseFolders);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        folder: Option.none(),
      });

      s.fail(BrowseFolders, UNREADABLE_ROOT)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain cannot read /root.")
        .expect(button("Use this folder"))
        .toHaveAttribute("aria-disabled", "true");
    })
  );

  it.effect(
    "clones a GitHub repo into a browsed folder and adds it under the repo's name",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AddProjectFormNoDeps, {
          brainId: BRAIN_A,
          submitLabel: "Add project",
        });

        s.click(button("GitHub repo"))
          .click(button("Clone and add"))
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "Enter a GitHub repo's address, such as https://github.com/owner/repo."
          )
          .type(
            textbox("GitHub repo"),
            "https://github.com/garden/raised-beds/tree/main"
          )
          .click(button("Browse"))
          .resolve(
            BrowseFolders,
            listingOf("/home/me/code", Option.some("/home/me"), [])
          )
          .click(button("Clone here"))
          .expect(textbox("Clone into"))
          .toHaveValue("/home/me/code")
          .expect(Locator.text("Clones to /home/me/code/raised-beds."))
          .toExist()
          .click(button("Clone and add"))
          .expectExact(CloneRepo);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          request: {
            address: "https://github.com/garden/raised-beds/tree/main",
            parent: "/home/me/code",
          },
        });

        s.keepPending(CloneRepo)
          .submit(textbox("Clone into"))
          .expectExact(CloneRepo)
          .resolve(CloneRepo, { path: "/home/me/code/raised-beds" })
          .expectExact(MintId)
          .resolve(MintId, "project-beds")
          .expectExact(CairnUi.AddProject);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: {
            projectId: ProjectId.make("project-beds"),
            title: "raised-beds",
            root: "/home/me/code/raised-beds",
            isScratch: false,
          },
        });

        s.resolve(CairnUi.AddProject, RECEIPT).emitted(
          AddProjectEvents.Added({ projectId: ProjectId.make("project-beds") })
        );
      })
  );

  it.effect(
    "creates a new repo named after the project and says why the brain could not",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AddProjectFormNoDeps, {
          brainId: BRAIN_A,
          submitLabel: "Add project",
        });

        s.click(button("New project"))
          .type(textbox("Project name"), "Herb spiral")
          .click(button("Create and add"))
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Pick the folder on the brain to create it in.")
          .type(textbox("Create in"), "/home/me/code")
          .expect(Locator.text("Creates /home/me/code/Herb-spiral."))
          .toExist()
          .click(button("Create and add"))
          .expectExact(CreateRepo);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          request: { title: "Herb spiral", parent: "/home/me/code" },
        });

        s.fail(
          CreateRepo,
          new BrainRequestFailed({
            operation: "createRepo",
            reason: "refused",
            status: Option.some(409),
            code: Option.some("folder_exists"),
            detail: Option.some("/home/me/code/Herb-spiral already exists."),
          })
        )
          .expect(HtmlLocator.role("alert"))
          .toHaveText("/home/me/code/Herb-spiral already exists.")
          .type(textbox("Project name"), "Herb spiral two")
          .click(button("Create and add"))
          .resolve(CreateRepo, { path: "/home/me/code/Herb-spiral-two" })
          .resolve(MintId, "project-spiral")
          .expectExact(CairnUi.AddProject);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: {
            projectId: ProjectId.make("project-spiral"),
            title: "Herb spiral two",
            root: "/home/me/code/Herb-spiral-two",
            isScratch: false,
          },
        });

        s.resolve(CairnUi.AddProject, RECEIPT).emitted(
          AddProjectEvents.Added({
            projectId: ProjectId.make("project-spiral"),
          })
        );
      })
  );

  it.effect("takes the code from a cairn://pair link", () =>
    Effect.gen(function* () {
      const link = formatPairingUri({
        url: "https://cellar.example",
        code: "CELLAR-1",
        brainId: Option.some(BRAIN_B),
        name: Option.some("Cellar"),
      });
      const s = yield* HtmlScene.make(PairFormNoDeps, {
        submitLabel: "Pair",
        suggested: Option.none(),
      });

      s.type(textbox("Brain address"), link)
        .click(button("Find brain"))
        .expectExact(ProbeBrain);

      assert.deepStrictEqual(s.pending[0]?.command.args, { address: link });

      s.resolve(
        ProbeBrain,
        probeOf("https://cellar.example", Option.some("CELLAR-1"))
      )
        .expect(textbox("Pairing code"))
        .toHaveValue("CELLAR-1")
        .click(button("Pair"))
        .expectExact(PairBrain);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        url: urlOf("https://cellar.example"),
        code: "CELLAR-1",
        label: "Web browser",
      });

      s.resolve(PairBrain, {
        brainId: BRAIN_B,
        name: "Cellar",
        state: "live",
      }).emitted(PairFormEvents.Paired({ brainId: BRAIN_B, name: "Cellar" }));
    })
  );

  it.effect("connects directly to a brain that trusts its network", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairFormNoDeps, {
        submitLabel: "Pair",
        suggested: Option.none(),
      });

      s.type(textbox("Brain address"), "http://cellar.local")
        .click(button("Find brain"))
        .resolve(
          ProbeBrain,
          probeOf("http://cellar.local", Option.none(), "local")
        )
        .expect(button("Connect directly"))
        .toExist()
        .click(button("Change address"))
        .expect(textbox("Brain address"))
        .toExist();
    })
  );

  it.effect("adds a second brain from the dialog", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AddBrainDialogNoDeps, { open: false });
      const dialog = HtmlLocator.role("dialog", { name: "Add a brain" });

      s.expect(dialog)
        .toBeAbsent()
        .props({ open: true })
        .expect(dialog)
        .toExist()
        .childEmit(
          PairFormNoDeps,
          PairFormEvents.Paired({ brainId: BRAIN_B, name: "Cellar" })
        )
        .emitted(AddBrainDialogEvents.Added({ brainId: BRAIN_B }));
    })
  );
});

const projectRow = (
  id: string,
  title: string,
  needsYou: boolean
): ProjectRow => ({
  projectId: ProjectId.make(id),
  title,
  isScratch: false,
  projectThread: Option.none(),
  managed: [],
  topLevel: [],
  liveCount: 0,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: needsYou ? 1 : 0,
  needsYou,
});

const sidebarOf = (rows: ReadonlyArray<ProjectRow>, needsYouCount: number) =>
  viewOf<ShellSidebar>({
    projects: rows.map((row): SidebarProject => ({
      projectId: row.projectId,
      title: row.title,
      root: `/home/projects/${row.title.toLowerCase()}`,
      isScratch: false,
      projectThreadId: Option.none(),
      earlierThreadIds: [],
    })),
    threads: [],
    requests: [],
    goals: [],
    visits: [],
    rows,
    needsYouCount,
  });

const ATTIC_SIDEBAR = sidebarOf(
  [projectRow("project-garden", "Garden", false)],
  0
);

const CELLAR_SIDEBAR = sidebarOf(
  [
    projectRow("project-workshop", "Workshop", true),
    projectRow("project-wine", "Wine racks", false),
  ],
  2
);

const shellProps = (brainId: BrainId, brains: ReadonlyArray<BrainLine>) => ({
  brainId,
  brains,
  route: Route.BrainHome({ brainId }),
  panel: "none" as const,
  overlay: "none" as const,
  clientSettings: DEFAULT_SETTINGS,
  brainUrl: "https://attic.example",
});

const projectBubble = (name: string) =>
  Locator.and(slot("project-bubble"), Locator.attr("aria-label", name));

describe("several brains", () => {
  it("keeps an emoji whole when it starts a name", () => {
    assert.strictEqual(brainInitials("🌱 seed shed"), "🌱S");
    assert.strictEqual(brainInitials("👩‍🌾 garden"), "👩‍🌾G");
    assert.strictEqual(brainInitials("potting shed"), "PS");
  });

  it.effect("counts what needs you on each brain without mixing them", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrainSwitcherNoDeps, {
        brains: [ATTIC, CELLAR],
        activeBrainId: Option.some(BRAIN_A),
      });

      s.expect(slot("needs-you-elsewhere"))
        .toBeAbsent()
        .childEmit(
          BrainBubble,
          `${BRAIN_A}:1`,
          BrainBubbleEvents.Counted({ brainId: BRAIN_A, count: 3 })
        )
        .expect(slot("needs-you-elsewhere"))
        .toBeAbsent()
        .childEmit(
          BrainBubble,
          `${BRAIN_B}:1`,
          BrainBubbleEvents.Counted({ brainId: BRAIN_B, count: 2 })
        )
        .expect(slot("needs-you-elsewhere"))
        .toHaveAttributes({ "aria-label": "2 need you on other brains" })
        .props({ brains: [ATTIC, CELLAR], activeBrainId: Option.some(BRAIN_B) })
        .expect(slot("needs-you-elsewhere"))
        .toHaveAttributes({ "aria-label": "3 need you on other brains" })
        .childEmit(
          BrainBubble,
          `${BRAIN_A}:1`,
          BrainBubbleEvents.Selected({ brainId: BRAIN_A })
        )
        .emitted(BrainSwitcherEvents.Selected({ brainId: BRAIN_A }))
        .click(button("Add brain"))
        .emitted(BrainSwitcherEvents.AddBrain());
    })
  );

  it.effect(
    "drops a brain's count once it goes offline and asks before removing it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(BrainSwitcherNoDeps, {
          brains: [ATTIC, CELLAR],
          activeBrainId: Option.some(BRAIN_A),
        });
        const confirm = HtmlLocator.role("group", {
          name: "Remove Cellar from this browser?",
        });

        s.childEmit(
          BrainBubble,
          `${BRAIN_B}:1`,
          BrainBubbleEvents.Counted({ brainId: BRAIN_B, count: 2 })
        )
          .expect(slot("needs-you-elsewhere"))
          .toHaveAttributes({ "aria-label": "2 need you on other brains" })
          .props({
            brains: [ATTIC, lineOf(BRAIN_B, "Cellar", "offline")],
            activeBrainId: Option.some(BRAIN_A),
          })
          .expect(slot("needs-you-elsewhere"))
          .toBeAbsent()
          .childEmit(
            KitMenu,
            `menu:${BRAIN_B}`,
            MenuEvents.Picked({ value: "remove" })
          )
          .expect(confirm)
          .toExist()
          .click(button("Keep"))
          .expect(confirm)
          .toBeAbsent()
          .childEmit(
            KitMenu,
            `menu:${BRAIN_B}`,
            MenuEvents.Picked({ value: "remove" })
          )
          .click(button("Remove"))
          .emitted(BrainSwitcherEvents.Remove({ brainId: BRAIN_B }))
          .expect(confirm)
          .toBeAbsent();
      })
  );

  it.effect("draws a brain that is not live without asking it anything", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrainSwitcherNoDeps, {
        brains: [ATTIC, lineOf(BRAIN_B, "Cellar", "reconnecting")],
        activeBrainId: Option.some(BRAIN_A),
      });

      s.expect(button("Cellar, Reconnecting"))
        .toHaveAttributes({ "data-state": "reconnecting" })
        .click(button("Cellar, Reconnecting"))
        .emitted(BrainSwitcherEvents.Selected({ brainId: BRAIN_B }));
    })
  );

  it.effect("reads one brain's needs-you count from that brain's sidebar", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrainBubbleNoDeps, {
        brain: CELLAR,
        active: false,
      });

      s.loaded("sidebar", CELLAR_SIDEBAR)
        .emitted(BrainBubbleEvents.Counted({ brainId: BRAIN_B, count: 2 }))
        .expect(button("Cellar, Live, 2 need you"))
        .toExist();
    })
  );

  it.effect("opens the phone drawer with a rail of its own", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ShellFrameNoDeps,
        shellProps(BRAIN_A, [ATTIC, CELLAR])
      );

      s.loaded("sidebar", ATTIC_SIDEBAR)
        .click(button("Open menu"))
        .expect(slot("drawer"))
        .toHaveAttributes({ "data-open": "true" })
        .childEmit(
          BrainSwitcherNoDeps,
          "brain-switcher:drawer",
          BrainSwitcherEvents.Selected({ brainId: BRAIN_B })
        )
        .emitted(ShellFrameEvents.SelectedBrain({ brainId: BRAIN_B }));
    })
  );

  it.effect("shows each brain's own projects and connection mark", () =>
    Effect.gen(function* () {
      const brains = [ATTIC, lineOf(BRAIN_B, "Cellar", "reconnecting")];
      const attic = yield* HtmlScene.make(
        ShellFrameNoDeps,
        shellProps(BRAIN_A, brains)
      );

      attic
        .loaded("sidebar", ATTIC_SIDEBAR)
        .expect(projectBubble("Garden"))
        .toExist()
        .expect(projectBubble("Workshop, needs you"))
        .toBeAbsent()
        .expect(slot("connection-mark"))
        .toBeAbsent()
        .childEmit(
          BrainSwitcherNoDeps,
          "brain-switcher:desktop",
          BrainSwitcherEvents.Selected({ brainId: BRAIN_B })
        )
        .emitted(ShellFrameEvents.SelectedBrain({ brainId: BRAIN_B }));

      const cellar = yield* HtmlScene.make(
        ShellFrameNoDeps,
        shellProps(BRAIN_B, brains)
      );

      cellar
        .loaded("sidebar", CELLAR_SIDEBAR)
        .expect(projectBubble("Workshop, needs you"))
        .toExist()
        .expect(projectBubble("Wine racks"))
        .toExist()
        .expect(projectBubble("Garden"))
        .toBeAbsent()
        .expect(slot("connection-mark"))
        .toBeAbsent()
        .givenChild(DelayedStatus, "connection-mark", {
          phase: "held",
          shown: Option.none(),
        })
        .expect(slot("connection-mark"))
        .toHaveText(
          "Cellar: Reconnecting The brain cannot be reached.Reconnect"
        )
        .click(button("Reconnect"))
        .emitted(ShellFrameEvents.ReconnectBrain({ brainId: BRAIN_B }));
    })
  );
});

const statusOf = (line: BrainLine) => ({
  brainId: line.brainId,
  name: line.name,
  url: line.url,
  state: line.state,
  problem: line.problem,
  mount: line.generation,
});

describe("the app across brains", () => {
  it.effect(
    "keeps a brain's shell through a reconnect and remounts it on fresh services",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(App, {});

        s.expect(Locator.text("Opening Cairn"))
          .toBeAbsent()
          .givenChild(DelayedStatus, "app-opening", {
            phase: "held",
            shown: Option.none(),
          })
          .expect(Locator.text("Opening Cairn"))
          .toExist()
          .expectExact(LoadClient, ConnectBrains)
          .resolve(LoadClient, {
            path: formatRoute(Route.BrainHome({ brainId: BRAIN_A })),
            activeBrainId: Option.some(BRAIN_A),
            pairedBrains: 2,
            pageAddress: Option.none(),
            settings: DEFAULT_SETTINGS,
          })
          .expect(slot("brain-connecting"))
          .toHaveText("Connecting to this brain")
          .expect(Locator.text("This brain is not paired here"))
          .toBeAbsent()
          .resolve(ConnectBrains, Component.noop)
          .expect(slot("brain-offline"))
          .toExist()
          .subscription(
            "connections",
            AppMessage.ChangedConnections({
              brains: [statusOf(ATTIC), statusOf(CELLAR)],
            })
          )
          .expect(slot("brain-offline"))
          .toBeAbsent()
          .childEmit(
            ShellFrame,
            `${BRAIN_A}:1`,
            ShellFrameEvents.SelectedBrain({ brainId: BRAIN_B })
          )
          .expectExact(SelectBrain, NavigateTo);

        assert.deepStrictEqual(
          s.pending.map((pending) => pending.command.args),
          [
            { brainId: BRAIN_B },
            { path: formatRoute(Route.BrainHome({ brainId: BRAIN_B })) },
          ]
        );

        s.resolve(SelectBrain, Component.noop)
          .resolve(NavigateTo, Component.noop)
          .subscription(
            "connections",
            AppMessage.ChangedConnections({
              brains: [
                statusOf(ATTIC),
                statusOf(lineOf(BRAIN_B, "Cellar", "reconnecting")),
              ],
            })
          )
          .subscription(
            "connections",
            AppMessage.ChangedConnections({
              brains: [statusOf(ATTIC), statusOf(CELLAR)],
            })
          )
          .childEmit(
            ShellFrame,
            `${BRAIN_B}:1`,
            ShellFrameEvents.ChangedPanel({ panel: "work" })
          )
          .subscription(
            "connections",
            AppMessage.ChangedConnections({
              brains: [
                statusOf(ATTIC),
                statusOf(lineOf(BRAIN_B, "Cellar", "live", 2)),
              ],
            })
          )
          .childEmit(ShellFrame, `${BRAIN_B}:2`, ShellFrameEvents.AddBrain())
          .childEmit(
            AddBrainDialogNoDeps,
            AddBrainDialogEvents.Added({ brainId: BRAIN_C })
          )
          .expectExact(NavigateTo);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          path: formatRoute(Route.BrainHome({ brainId: BRAIN_C })),
        });

        s.resolve(NavigateTo, Component.noop)
          .expect(slot("brain-offline"))
          .toExist();
      })
  );
});

const fleet = () => {
  const attic = serverOf("attic.example.test", "Attic", "attic-token");
  const studio = serverOf("studio.example.test:3774", "Studio", "studio-token");
  const seen: Array<SeenRequest> = [];

  return { attic, studio, seen };
};

const withFleet = <A, E>(
  body: (
    servers: ReturnType<typeof fleet>
  ) => Effect.Effect<
    A,
    E,
    ProbeBrain | PairBrain | BrainCatalog | ConnectionSupervisor
  >
) =>
  Effect.gen(function* () {
    const servers = fleet();
    const dials = yield* Queue.unbounded<Dial>();
    const layer = Layer.mergeAll(ProbeBrain.layer, PairBrain.layer).pipe(
      Layer.provideMerge(ConnectionSupervisor.layerNoDeps),
      Layer.provideMerge(BrainClock.layerTest),
      Layer.provideMerge(
        fakeBrainsLayer(
          [servers.attic, servers.studio],
          servers.seen,
          dials,
          true
        )
      )
    );

    return yield* body(servers).pipe(Effect.provide(layer));
  });

const tokensSent = (seen: ReadonlyArray<SeenRequest>, host: string) =>
  seen
    .filter((request) => request.host === host)
    .flatMap((request) => Option.toArray(request.authorization));

describe("pairing against fake brains", () => {
  it.effect(
    "adds one brain by address and code and a second by pairing link",
    () =>
      withFleet(({ attic, studio, seen }) =>
        Effect.gen(function* () {
          const atticProbe = yield* ProbeBrain.make({
            address: "http://attic.example.test",
          }).effect;

          assert.isTrue(Option.isNone(atticProbe.code));
          assert.strictEqual(atticProbe.descriptor.brainId, attic.brainId);

          yield* PairBrain.make({
            url: atticProbe.url,
            code: attic.pairingCode,
            label: "Web browser",
          }).effect;

          const link = formatPairingUri({
            url: "http://studio.example.test:3774",
            code: studio.pairingCode,
            brainId: Option.some(studio.brainId),
            name: Option.some(studio.name),
          });
          const studioProbe = yield* ProbeBrain.make({ address: link }).effect;

          assert.deepStrictEqual(
            studioProbe.code,
            Option.some(studio.pairingCode)
          );
          assert.deepStrictEqual(
            studioProbe.expectedBrainId,
            Option.some(studio.brainId)
          );

          const paired = yield* PairBrain.make({
            url: studioProbe.url,
            code: Option.getOrElse(studioProbe.code, () => ""),
            label: "Web browser",
          }).effect;

          assert.strictEqual(paired.brainId, studio.brainId);

          const catalog = yield* BrainCatalog;
          const listed = yield* catalog.list;

          assert.deepStrictEqual(
            listed.map((entry) => entry.brainId).toSorted(),
            [attic.brainId, studio.brainId].toSorted()
          );
          assert.deepStrictEqual(
            yield* catalog.activeBrainId,
            Option.some(studio.brainId)
          );

          const supervisor = yield* ConnectionSupervisor;

          assert.isTrue(Option.isSome(yield* supervisor.get(attic.brainId)));
          assert.isTrue(Option.isSome(yield* supervisor.get(studio.brainId)));

          assert.isTrue(
            tokensSent(seen, attic.host).every(
              (header) => header === "Bearer attic-token"
            )
          );
          assert.isTrue(
            tokensSent(seen, studio.host).every(
              (header) => header === "Bearer studio-token"
            )
          );
        })
      )
  );

  it.effect("refuses a wrong code and a link that names another brain", () =>
    withFleet(({ attic, studio }) =>
      Effect.gen(function* () {
        const wrongCode = yield* Effect.exit(
          PairBrain.make({
            url: urlOf("http://attic.example.test"),
            code: "NOPE-0",
            label: "Web browser",
          }).effect
        );

        assert.isTrue(Exit.isFailure(wrongCode));

        const mismatch = yield* Effect.flip(
          ProbeBrain.make({
            address: formatPairingUri({
              url: "http://studio.example.test:3774",
              code: studio.pairingCode,
              brainId: Option.some(attic.brainId),
              name: Option.none(),
            }),
          }).effect
        );

        assert.strictEqual(mismatch.reason, "brain_mismatch");
      })
    )
  );
});

const scratchRow = (model: Option.Option<ModelSpec>): ProjectRow => ({
  ...projectRow("project-scratch", "Scratch", false),
  isScratch: true,
  topLevel: Option.toArray(
    Option.map(model, (spec) => ({
      threadId: ThreadId.make("thread-scratch-old"),
      title: Option.some(Title.make("Scratch")),
      model: Option.some(spec),
      relation: Option.none(),
      run: {
        activity: "idle" as const,
        runId: Option.none(),
        errorClass: Option.none(),
        errorDetail: Option.none(),
        startedAt: Option.none(),
        endedAt: Option.none(),
      },
      resting: false,
      pendingRequests: NonNegativeInt.make(0),
      requestKinds: [],
      liveChildren: 0,
      unseen: false,
      goal: Option.none(),
      lastActivityAt: AT,
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    }))
  ),
});

const scratchModelOnStart = (
  row: ProjectRow,
  settings: ReturnType<typeof brainSettings>
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ShellFrameNoDeps, {
      ...shellProps(BRAIN_A, [ATTIC]),
      overlay: "scratch" as const,
    });

    s.loaded("sidebar", sidebarOf([row], 0))
      .loaded("settings", viewOf(settings))
      .click(button(row.topLevel.length > 0 ? "Clear" : "Start scratch thread"))
      .resolve(MintId, "scratch-new")
      .expectExact(CairnUi.LaunchScratchThread);

    const model = launchModelOf(s.pending[0]?.command.args);

    s.resolve(CairnUi.LaunchScratchThread, RECEIPT);

    if (row.topLevel.length > 0) {
      s.resolve(CairnUi.DeleteThread, RECEIPT);
    }

    return { s, model };
  });

describe("the scratch thread", () => {
  it.effect(
    "starts on the last used model, keeps the old scratch thread's model when it is still offered, and explains when there is none",
    () =>
      Effect.gen(function* () {
        const first = yield* scratchModelOnStart(
          scratchRow(Option.none()),
          brainSettings()
        );

        assert.deepStrictEqual(first.model, Option.some(SONNET));

        const kept = yield* scratchModelOnStart(
          scratchRow(Option.some(KIMI)),
          brainSettings()
        );

        assert.deepStrictEqual(kept.model, Option.some(KIMI));

        const gone = yield* scratchModelOnStart(
          scratchRow(Option.some(ModelSpec.make("openrouter/gone"))),
          brainSettings()
        );

        assert.deepStrictEqual(gone.model, Option.some(SONNET));

        const s = yield* HtmlScene.make(ShellFrameNoDeps, {
          ...shellProps(BRAIN_A, [ATTIC]),
          overlay: "scratch" as const,
        });

        s.loaded("sidebar", sidebarOf([scratchRow(Option.none())], 0))
          .loaded("settings", viewOf(brainSettings({}, [])))
          .click(button("Start scratch thread"))
          .resolve(MintId, "scratch-new")
          .expectNone()
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "No provider is connected. Connect one in Settings to choose a model."
          );
      })
  );
});
