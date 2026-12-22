import type { HandDiscovery } from "@cairn/domain/HandRequests";
import type { HandStatus } from "@cairn/domain/HandStatus";
import { HAND_TITLE_RULE, UNCHECKED_HAND } from "@cairn/domain/HandStatus";
import { ProjectId } from "@cairn/domain/Ids";
import { BranchName, HandName, HandPath, Title } from "@cairn/domain/Types";
import { handMachinesOf } from "@cairn/domain/views/MachinesView";
import type {
  HandMachine,
  ProjectLocation,
} from "@cairn/domain/views/MachinesView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import {
  AddHandEvents,
  AddHandFormNoDeps,
  needsPaths,
} from "../src/features/machines/AddHandForm.ts";
import {
  HandCardEvents,
  HandCardMessage,
  HandCardNoDeps,
} from "../src/features/machines/HandCard.ts";
import {
  FocusFirstField,
  HandEditEvents,
  HandEditFormNoDeps,
} from "../src/features/machines/HandEditForm.ts";
import {
  handFieldProblem,
  handFolderProblem,
} from "../src/features/machines/HandFields.ts";
import {
  HandFoldersMessage,
  HandFoldersNoDeps,
} from "../src/features/machines/HandFolders.ts";
import type { HandHold } from "../src/features/machines/MachineHeld.ts";
import { FocusWasLost } from "../src/features/machines/MachineParts.ts";
import {
  folderTail,
  machinesOf,
  onPlace,
  placeOfHandFolder,
  placesOfThreads,
} from "../src/features/machines/MachinePlace.ts";
import { MachinesSectionNoDeps } from "../src/features/machines/MachinesSection.ts";
import {
  agentStatus,
  reachStatus,
  statusAdvice,
} from "../src/features/machines/MachineStatus.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import {
  CheckHand,
  ClearHandFolder,
  DiscoverHand,
  ProbeHand,
  RegisterHand,
  RemoveHand,
  SetHandFolder,
  UpdateHand,
} from "../src/queries/HandCalls.ts";
import { HandIsHeld } from "../src/queries/HandIsHeld.ts";
import {
  AT,
  BRAIN_A,
  handLine,
  MAC,
  MAC_FOLDER,
  machinesView,
  THREAD,
} from "./Fixtures.ts";
import { focusTarget } from "./FocusTarget.ts";

const button = (name: string) => HtmlLocator.role("button", { name });

const field = (name: string) => HtmlLocator.role("textbox", { name });

const slot = (name: string) => Locator.attr("data-slot", name);

const GARDEN: ProjectLocation = {
  projectId: ProjectId.make("project-garden"),
  title: "Garden",
  root: "/home/me/garden",
};

const ORCHARD: ProjectLocation = {
  projectId: ProjectId.make("project-orchard"),
  title: "Orchard",
  root: "/home/me/orchard",
};

const READY: HandStatus = {
  reach: "reachable",
  detail: Option.none(),
  system: Option.some({ os: "Darwin", arch: "arm64" }),
  runtime: "ready",
  agent: { provider: "codex", state: "ready", version: Option.some("0.145.0") },
  checkedAt: Option.some(AT),
};

const UNREACHABLE: HandStatus = {
  ...UNCHECKED_HAND,
  reach: "unreachable",
  detail: Option.some("Connection timed out"),
  checkedAt: Option.some(AT),
};

const refused = (
  operation: "registerHand" | "setHandFolder",
  code: string,
  detail: string
) =>
  new BrainRequestFailed({
    operation,
    reason: "refused",
    status: Option.some(409),
    code: Option.some(code),
    detail: Option.some(detail),
  });

const machineOf = (status: HandStatus = READY): HandMachine =>
  Option.getOrThrow(
    Option.fromUndefinedOr(
      handMachinesOf(
        Option.getOrThrow(
          machinesView({
            projects: [GARDEN, ORCHARD],
            hands: [
              handLine({
                status,
                folders: [
                  {
                    projectId: GARDEN.projectId,
                    folder: MAC_FOLDER,
                    isGit: true,
                    branch: Option.some(BranchName.make("main")),
                    checkedAt: AT,
                  },
                ],
              }),
            ],
          }).state
        )
      )[0]
    )
  );

describe("what a machine's status says", () => {
  it("never calls an unchecked machine ready", () => {
    assert.strictEqual(reachStatus(UNCHECKED_HAND).word, "Not checked");
    assert.strictEqual(
      reachStatus({ ...UNCHECKED_HAND, checkedAt: Option.some(AT) }).word,
      "Unknown"
    );
    assert.strictEqual(reachStatus(UNREACHABLE).word, "Unreachable");
    assert.strictEqual(agentStatus(READY.agent).word, "Ready, 0.145.0");
  });

  it("tells unavailable and unknown apart by mark as well as colour", () => {
    const marks = (
      ["unknown", "unreachable", "untrusted", "reachable"] as const
    )
      .map((reach) => reachStatus({ reach, checkedAt: Option.some(AT) }))
      .map(({ mark }) => mark);

    assert.lengthOf(new Set(marks), marks.length);
  });

  it("adds advice for a signed out agent, and none where the brain says it", () => {
    assert.deepStrictEqual(
      statusAdvice({ ...UNCHECKED_HAND, reach: "untrusted" }),
      []
    );
    assert.match(
      statusAdvice({
        ...READY,
        agent: { ...READY.agent, state: "signed_out" },
      })[0] ?? "",
      /Sign in to Codex on that machine/u
    );
  });
});

describe("what a hand's fields accept", () => {
  it("explains a name the brain would refuse", () => {
    assert.deepStrictEqual(handFieldProblem("name", ""), Option.none());
    assert.deepStrictEqual(handFieldProblem("name", "mac-2"), Option.none());

    for (const name of ["Mac", "my mac", "-mac", "m".repeat(33)]) {
      assert.isTrue(Option.isSome(handFieldProblem("name", name)), name);
    }

    assert.deepStrictEqual(
      handFieldProblem("name", "mac", new Set(["mac"])),
      Option.some("mac is registered already.")
    );
  });

  it("holds a title to the brain's rule for a machine's title", () => {
    assert.deepStrictEqual(
      [
        "Laptop (prod), in /safe",
        "m".repeat(64),
        "Studio\u200BMac",
        "m".repeat(65),
      ].map((title) => handFieldProblem("title", title)),
      [
        Option.none(),
        Option.none(),
        Option.some(HAND_TITLE_RULE),
        Option.some(HAND_TITLE_RULE),
      ]
    );
  });

  it("wants absolute paths and one plain host", () => {
    assert.isTrue(Option.isSome(handFieldProblem("runtime", "node")));
    assert.isTrue(Option.isNone(handFieldProblem("runtime", "/usr/bin/node")));
    assert.isTrue(Option.isSome(handFieldProblem("host", "-oProxyCommand=x")));
    assert.isTrue(Option.isSome(handFolderProblem("~/code")));
    assert.isTrue(Option.isNone(handFolderProblem("/Users/me/code")));
  });
});

describe("where a thread runs", () => {
  it("names a registered, a removed and a never registered hand", () => {
    const machines = machinesView({
      hands: [
        handLine(),
        {
          name: HandName.make("old"),
          hand: {
            _tag: "Removed",
            title: "Old laptop",
            host: "old.invalid",
            removedAt: AT,
          },
        },
      ],
      threads: [
        {
          threadId: THREAD,
          hand: MAC,
          working: true,
          leftovers: [],
          deleted: false,
        },
      ],
    }).state;
    const at = (hand: string) =>
      placeOfHandFolder(machines, {
        hand: HandName.make(hand),
        folder: "/Users/me/beds",
      });

    assert.strictEqual(onPlace(at("mac")), "On Potting shed Mac");
    assert.strictEqual(at("mac").standing, "registered");
    assert.strictEqual(at("old").title, "Old laptop");
    assert.strictEqual(at("old").standing, "removed");
    assert.strictEqual(at("ghost").title, "ghost");
    assert.strictEqual(at("ghost").standing, "unknown");
    assert.strictEqual(
      placesOfThreads(machines).get(THREAD)?.title,
      "Potting shed Mac"
    );
    assert.deepStrictEqual(
      machinesOf(AsyncResult.initial(true)),
      Option.none()
    );
  });

  it("keeps the end of a long folder", () => {
    assert.strictEqual(folderTail("/Users/me"), "/Users/me");
    assert.strictEqual(
      folderTail("/Users/me/Developer/projects/garden"),
      "…/projects/garden"
    );
  });
});

const TYPED_EXACTLY = {
  autocapitalize: "none",
  autocorrect: "off",
  spellcheck: "false",
};

const discovered = (fields: Partial<HandDiscovery> = {}): HandDiscovery => ({
  host: "shed.invalid",
  reach: "reachable",
  detail: Option.none(),
  system: Option.some({ os: "Darwin", arch: "arm64" }),
  runtimes: [HandPath.make("/opt/homebrew/bin/node")],
  agents: [
    HandPath.make("/opt/homebrew/bin/codex"),
    HandPath.make("/Users/me/.bun/bin/codex"),
  ],
  ...fields,
});

const namedForm = Effect.map(
  HtmlScene.make(AddHandFormNoDeps, { brainId: BRAIN_A, taken: [] }),
  (s) =>
    s
      .type(field("Title"), "Potting shed Mac")
      .type(field("Name"), "mac")
      .type(field("SSH host"), "shed.invalid")
);

const readyForm = Effect.map(namedForm, (s) =>
  s
    .type(field("Runtime path"), "/opt/homebrew/bin/node")
    .type(field("Codex path"), "/opt/homebrew/bin/codex")
    .click(button("Check connection"))
    .resolve(ProbeHand, { status: READY, readiness: { _tag: "Ready" } })
    .resolve(HtmlCommand.ScrollIntoView, { found: true })
);

const HOST_REFUSED = refused(
  "registerHand",
  "hand_unreachable",
  "shed.invalid cannot be reached."
);

describe("adding a machine", () => {
  it.effect("takes an id, a host and a path exactly as they are typed", () =>
    Effect.gen(function* () {
      const s = yield* namedForm;

      for (const name of [
        "Name",
        "SSH host",
        "Runtime path",
        "Codex path",
        "Cairn's folder there",
      ]) {
        s.expect(field(name)).toHaveAttributes(TYPED_EXACTLY);
      }

      s.expect(field("Title")).toHaveAttribute("autocapitalize", false);
    })
  );

  it("opens the paths only when there is one to type or check", () => {
    assert.isFalse(needsPaths(discovered()));
    assert.isTrue(needsPaths(discovered({ runtimes: [] })));
    assert.isTrue(
      needsPaths(discovered({ detail: Option.some("The list was cut.") }))
    );
    assert.isFalse(
      needsPaths(discovered({ reach: "unreachable", agents: [] }))
    );
  });

  it.effect("finds the programs and registers the one picked", () =>
    Effect.gen(function* () {
      const s = yield* namedForm;

      s.expect(button("Check connection"))
        .toHaveAttribute("aria-disabled", "true")
        .click(button("Find on this machine"))
        .expectExact(DiscoverHand)
        .resolve(DiscoverHand, discovered())
        .expect(slot("hand-found"))
        .toHaveText(/Reachable.*macOS, arm64.*\/opt\/homebrew\/bin\/node/u)
        .fire(
          HtmlLocator.role("combobox", { name: "Codex to use" }),
          "change",
          {
            value: "/Users/me/.bun/bin/codex",
          }
        )
        .click(button("Check connection"))
        .expectExact(ProbeHand);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        request: {
          host: "shed.invalid",
          runtime: "/opt/homebrew/bin/node",
          agent: "/Users/me/.bun/bin/codex",
          home: ".cairn-hand",
        },
      });

      s.resolve(ProbeHand, { status: READY, readiness: { _tag: "Ready" } })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .click(button("Add machine"))
        .expectExact(RegisterHand)
        .resolve(RegisterHand, {
          name: MAC,
          title: Title.make("Potting shed Mac"),
          status: READY,
          readiness: { _tag: "Ready" },
        })
        .emitted(AddHandEvents.Added({ name: MAC }));
    })
  );

  it.effect("opens the paths when a program was not found", () =>
    Effect.gen(function* () {
      const s = yield* namedForm;

      s.click(button("Find on this machine"))
        .resolve(DiscoverHand, discovered({ agents: [] }))
        .expect(slot("found-agent"))
        .toHaveText(/Not found.*Codex was not found there/u)
        .expect(button("Check connection"))
        .toHaveAttribute("aria-disabled", "true")
        .type(field("Codex path"), "/opt/codex")
        .expect(button("Check connection"))
        .toBeDisabled(false);
    })
  );

  it.effect("says an unreachable machine as its status would", () =>
    Effect.gen(function* () {
      const s = yield* namedForm;

      s.click(button("Find on this machine"))
        .resolve(
          DiscoverHand,
          discovered({
            reach: "untrusted",
            detail: Option.some("Host key verification failed."),
            system: Option.none(),
            runtimes: [],
            agents: [],
          })
        )
        .expect(slot("hand-found"))
        .toHaveText(/No SSH trust.*Host key verification failed\./u)
        .expect(slot("found-agent"))
        .toBeAbsent()
        .type(field("SSH host"), "other.invalid")
        .expect(slot("hand-found"))
        .toBeAbsent();
    })
  );

  it.effect("registers only what it has reached as typed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AddHandFormNoDeps, {
        brainId: BRAIN_A,
        taken: [],
      });

      s.expect(button("Add machine"))
        .toHaveAttribute("aria-disabled", "true")
        .type(field("Title"), "Potting shed Mac")
        .type(field("Name"), "mac")
        .type(field("SSH host"), "shed.invalid")
        .type(field("Runtime path"), "/opt/homebrew/bin/node")
        .type(field("Codex path"), "/opt/homebrew/bin/codex")
        .click(button("Check connection"))
        .expectExact(ProbeHand)
        .resolve(ProbeHand, {
          status: UNREACHABLE,
          readiness: { _tag: "Unavailable", reason: "unreachable" },
        })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(slot("hand-check-result"))
        .toHaveText(/Unreachable.*Connection timed out/u)
        .expect(button("Add machine"))
        .toHaveAttribute("aria-disabled", "true")
        .click(button("Check connection"))
        .expectExact(ProbeHand)
        .resolve(ProbeHand, { status: READY, readiness: { _tag: "Ready" } })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(slot("hand-check-result"))
        .toHaveText(/Reachable.*macOS, arm64.*Ready, 0\.145\.0/u)
        .expect(button("Add machine"))
        .toBeDisabled(false)
        .type(field("SSH host"), "other.invalid")
        .expect(button("Add machine"))
        .toHaveAttribute("aria-disabled", "true")
        .expect(slot("hand-check-result"))
        .toBeAbsent()
        .type(field("SSH host"), "shed.invalid")
        .expect(button("Add machine"))
        .toHaveAttribute("aria-disabled", "true")
        .click(button("Check connection"))
        .resolve(ProbeHand, { status: READY, readiness: { _tag: "Ready" } })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .click(button("Add machine"))
        .expectExact(RegisterHand)
        .fail(
          RegisterHand,
          refused("registerHand", "hand_name_taken", "mac was used before.")
        )
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(field("Name"))
        .toHaveAttribute("aria-invalid", "true")
        .expect(slot("hand-check-result"))
        .toExist()
        .expect(button("Add machine"))
        .toHaveAttribute("aria-disabled", "true")
        .click(button("Check connection"))
        .resolve(ProbeHand, { status: READY, readiness: { _tag: "Ready" } })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(button("Add machine"))
        .toHaveAttribute("aria-disabled", "true")
        .type(field("Name"), "mac-2")
        .expect(button("Add machine"))
        .toBeDisabled(false);
    })
  );

  it.effect("forgets a check once the brain could not reach the host", () =>
    Effect.gen(function* () {
      const s = yield* readyForm;

      s.click(button("Add machine"))
        .fail(RegisterHand, HOST_REFUSED)
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(field("SSH host"))
        .toHaveAttribute("aria-invalid", "true")
        .expect(slot("hand-check-result"))
        .toBeAbsent()
        .expect(button("Add machine"))
        .toHaveAttribute("aria-disabled", "true")
        .click(button("Check connection"))
        .resolve(ProbeHand, { status: READY, readiness: { _tag: "Ready" } })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(button("Add machine"))
        .toBeDisabled(false);
    })
  );

  it.effect("drops what it found once the host stops answering", () =>
    Effect.gen(function* () {
      const s = yield* namedForm;

      s.click(button("Find on this machine"))
        .resolve(DiscoverHand, discovered())
        .click(button("Check connection"))
        .resolve(ProbeHand, { status: READY, readiness: { _tag: "Ready" } })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(slot("hand-found"))
        .toHaveText(/Reachable/u)
        .click(button("Add machine"))
        .fail(RegisterHand, HOST_REFUSED)
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(slot("hand-found"))
        .toBeAbsent()
        .click(button("Find on this machine"))
        .resolve(DiscoverHand, discovered())
        .click(button("Check connection"))
        .resolve(ProbeHand, {
          status: UNREACHABLE,
          readiness: { _tag: "Unavailable", reason: "unreachable" },
        })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(slot("hand-found"))
        .toBeAbsent()
        .expect(slot("hand-check-result"))
        .toHaveText(/Unreachable/u);
    })
  );

  it.effect("does not blame a host typed after the request was sent", () =>
    Effect.gen(function* () {
      const s = yield* readyForm;

      s.click(button("Add machine"))
        .keepPending(RegisterHand)
        .type(field("SSH host"), "other.invalid")
        .fail(RegisterHand, HOST_REFUSED)
        .expect(field("SSH host"))
        .toHaveAttribute("aria-invalid", false);
    })
  );
});

const SHED_PROGRAMS = discovered({
  agents: [HandPath.make("/opt/homebrew/bin/codex")],
});

describe("a check that takes long", () => {
  it.effect("is sent once, however often the form is submitted", () =>
    Effect.gen(function* () {
      const s = yield* namedForm;
      const form = slot("add-hand");

      s.submit(form)
        .keepPending(DiscoverHand)
        .submit(form)
        .expectExact(DiscoverHand)
        .expect(button("Looking on this machine"))
        .toHaveAttribute("aria-busy", "true")
        .resolve(DiscoverHand, SHED_PROGRAMS)
        .submit(form)
        .keepPending(ProbeHand)
        .submit(form)
        .expectExact(ProbeHand)
        .expect(button("Checking connection"))
        .toHaveAttribute("aria-busy", "true")
        .expect(button("Find on this machine"))
        .toHaveAttribute("aria-disabled", "true")
        .resolve(ProbeHand, { status: READY, readiness: { _tag: "Ready" } })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .submit(form)
        .keepPending(RegisterHand)
        .submit(form)
        .expectExact(RegisterHand)
        .fail(
          RegisterHand,
          refused("registerHand", "hand_name_taken", "mac was used before.")
        )
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(button("Find on this machine"))
        .toBeDisabled(false);
    })
  );

  it.effect("says why a host that let the brain in is still unknown", () =>
    Effect.gen(function* () {
      const s = yield* namedForm;
      const detail =
        "SSH connected, but the check could not run there: this account is not available";

      s.submit(slot("add-hand"))
        .resolve(
          DiscoverHand,
          discovered({
            reach: "unknown",
            detail: Option.some(detail),
            system: Option.none(),
            runtimes: [],
            agents: [],
          })
        )
        .expect(slot("hand-found"))
        .toHaveText(/Unknown.*SSH connected, but the check could not run/u);
    })
  );

  it.effect("does not undo what another device changed meanwhile", () =>
    Effect.gen(function* () {
      const props = { brainId: BRAIN_A, machine: machineOf() };
      const s = yield* HtmlScene.make(HandEditFormNoDeps, props);

      s.expectMount(FocusFirstField())
        .props({
          ...props,
          machine: { ...props.machine, host: "moved.invalid" },
        })
        .type(field("Title"), "Greenhouse Mac")
        .click(button("Save"))
        .emitted(HandEditEvents.Began())
        .expectExact(UpdateHand);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        request: { name: MAC, title: Title.make("Greenhouse Mac") },
      });
      s.resolve(UpdateHand, {
        name: MAC,
        title: Title.make("Greenhouse Mac"),
        status: READY,
        readiness: { _tag: "Ready" },
      }).emitted(HandEditEvents.Saved());
    })
  );

  it.effect(
    "saves a connection change under a title kept from before the rule",
    () =>
      Effect.gen(function* () {
        const kept =
          "The potting shed Mac\u200B that sits behind the greenhouse by the old rain barrel";
        const s = yield* HtmlScene.make(HandEditFormNoDeps, {
          brainId: BRAIN_A,
          machine: { ...machineOf(), title: kept },
        });

        s.expectMount(FocusFirstField())
          .expect(Locator.text(HAND_TITLE_RULE))
          .toBeAbsent()
          .type(field("SSH host"), "other.invalid")
          .submit(slot("hand-edit"))
          .emitted(HandEditEvents.Began())
          .expectExact(UpdateHand);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          request: { name: MAC, host: "other.invalid" },
        });
        s.fail(UpdateHand, UNCONFIRMED).emitted(
          HandEditEvents.Held({ hold: HOLD })
        );

        const renamed = yield* HtmlScene.make(HandEditFormNoDeps, {
          brainId: BRAIN_A,
          machine: { ...machineOf(), title: kept },
        });

        renamed
          .expectMount(FocusFirstField())
          .type(field("Title"), `${kept}!`)
          .expect(Locator.text(HAND_TITLE_RULE))
          .toExist()
          .expect(button("Save"))
          .toHaveAttribute("aria-disabled", "true");
      })
  );

  it.effect("saves an edit once, and can be tried again when refused", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HandEditFormNoDeps, {
        brainId: BRAIN_A,
        machine: machineOf(),
      });
      const form = slot("hand-edit");

      s.expectMount(FocusFirstField())
        .type(field("SSH host"), "other.invalid")
        .submit(form)
        .emitted(HandEditEvents.Began())
        .keepPending(UpdateHand)
        .submit(form)
        .expectExact(UpdateHand)
        .fail(UpdateHand, UNCONFIRMED)
        .emitted(HandEditEvents.Held({ hold: HOLD }))
        .submit(form)
        .emitted(HandEditEvents.Began())
        .expectExact(UpdateHand)
        .fail(UpdateHand, UNCONFIRMED)
        .emitted(HandEditEvents.Held({ hold: HOLD }));
    })
  );
});

describe("a hand's project folders", () => {
  const props = {
    brainId: BRAIN_A,
    name: MAC,
    title: "Potting shed Mac",
    folders: machineOf().folders,
    projects: [GARDEN, ORCHARD],
  };

  it.effect("links a project not linked yet and says what it found", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HandFoldersNoDeps, props);

      s.expect(slot("hand-folder"))
        .toHaveText(/Garden\/Users\/me\/bedsBranch main/u)
        .click(button("Link a project folder on Potting shed Mac"));

      assert.strictEqual(focusTarget(s), "Project");

      s.resolve(HtmlCommand.Focus, { found: true })
        .type(field("Folder on Potting shed Mac"), "/Users/me/missing")
        .click(button("Link folder"))
        .expectExact(SetHandFolder)
        .fail(
          SetHandFolder,
          refused(
            "setHandFolder",
            "folder_missing",
            "mac has no /Users/me/missing."
          )
        )
        .expect(slot("folder-form"))
        .toHaveText(/mac has no \/Users\/me\/missing\./u)
        .type(field("Folder on Potting shed Mac"), "/Users/me/orchard")
        .click(button("Link folder"))
        .expectExact(SetHandFolder);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        request: {
          name: MAC,
          projectId: ORCHARD.projectId,
          folder: HandPath.make("/Users/me/orchard"),
        },
      });

      s.resolve(SetHandFolder, {
        name: MAC,
        projectId: ORCHARD.projectId,
        found: {
          folder: HandPath.make("/Users/me/orchard"),
          isGit: true,
          branch: Option.some(BranchName.make("main")),
        },
      });

      assert.strictEqual(focusTarget(s), "Project folders");

      s.resolve(HtmlCommand.Focus, { found: true })
        .expect(slot("folder-form"))
        .toBeAbsent()
        .expect(HtmlLocator.role("status"))
        .toHaveText(
          "Found /Users/me/orchard on Potting shed Mac, on branch main. Linked."
        );
    })
  );

  it.effect("unlinks a folder only after asking", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HandFoldersNoDeps, props);

      s.click(button("Unlink Garden"));
      assert.strictEqual(focusTarget(s), "Keep");
      s.resolve(HtmlCommand.Focus, { found: true }).click(button("Keep"));
      assert.strictEqual(focusTarget(s), "Unlink Garden");
      s.resolve(HtmlCommand.Focus, { found: true })
        .click(button("Unlink Garden"))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(slot("folder-clear"))
        .toHaveText(/The files stay on Potting shed Mac/u)
        .click(button("Unlink folder"))
        .expectExact(ClearHandFolder)
        .resolve(ClearHandFolder, { cleared: true });
      assert.strictEqual(focusTarget(s), "Project folders");
      s.resolve(HtmlCommand.Focus, { found: true });
    })
  );

  it.effect("returns to Change when a change is saved or given up", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HandFoldersNoDeps, props);
      const change = button("Change the folder of Garden");

      s.click(change);
      assert.strictEqual(focusTarget(s), "Folder on Potting shed Mac");
      s.resolve(HtmlCommand.Focus, { found: true })
        .expect(field("Folder on Potting shed Mac"))
        .toHaveAttributes(TYPED_EXACTLY)
        .click(button("Cancel"));
      assert.strictEqual(focusTarget(s), "Change the folder of Garden");
      s.resolve(HtmlCommand.Focus, { found: true })
        .click(change)
        .resolve(HtmlCommand.Focus, { found: true })
        .click(button("Save folder"))
        .resolve(SetHandFolder, {
          name: MAC,
          projectId: GARDEN.projectId,
          found: { folder: MAC_FOLDER, isGit: false, branch: Option.none() },
        });
      assert.strictEqual(focusTarget(s), "Change the folder of Garden");
      s.resolve(HtmlCommand.Focus, { found: true });
    })
  );

  it.effect("keeps a late refusal off the next folder", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HandFoldersNoDeps, props);

      s.click(button("Change the folder of Garden"))
        .resolve(HtmlCommand.Focus, { found: true })
        .click(button("Save folder"))
        .keepPending(SetHandFolder)
        .click(button("Link a project folder on Potting shed Mac"))
        .resolve(HtmlCommand.Focus, { found: true })
        .fail(
          SetHandFolder,
          refused("setHandFolder", "folder_missing", "mac has no such folder.")
        )
        .expect(slot("folder-form"))
        .toHaveText(/^(?!.*no such folder)/u);
    })
  );

  it.effect("unlinks once, however often it is confirmed", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(HandFoldersNoDeps, props);

      story
        .send(HandFoldersMessage.AskedClear({ projectId: GARDEN.projectId }))
        .resolve(HtmlCommand.Focus, { found: true })
        .send(HandFoldersMessage.ConfirmedClear())
        .keepPending(ClearHandFolder)
        .send(HandFoldersMessage.ConfirmedClear())
        .expectExact(ClearHandFolder)
        .resolve(ClearHandFolder, { cleared: true })
        .resolve(HtmlCommand.Focus, { found: true });
    })
  );
});

const cardWith = (machine: HandMachine = machineOf()) =>
  HtmlScene.make(HandCardNoDeps, {
    brainId: BRAIN_A,
    machine,
    projects: [GARDEN],
  });

describe("a hand's card", () => {
  it.effect("shows a title kept from before the rule as one plain line", () =>
    Effect.gen(function* () {
      const s = yield* cardWith({
        ...machineOf(),
        title: "Potting\u200Bshed\tMac",
      });

      s.expect(HtmlLocator.role("heading", { name: "Potting shed Mac" }))
        .toExist()
        .expect(button("Remove Potting shed Mac"))
        .toExist();
    })
  );

  it.effect("names a machine by its name when its title shows nothing", () =>
    Effect.gen(function* () {
      const machine = machineOf();
      const s = yield* cardWith({ ...machine, title: "\u200B\t" });

      s.expect(HtmlLocator.role("heading", { name: machine.name })).toExist();
    })
  );

  it.effect("shows what a check found with the marks of its status", () =>
    Effect.gen(function* () {
      for (const { readiness, tone, words } of [
        { readiness: { _tag: "Ready" } as const, tone: "done", words: "Ready" },
        {
          readiness: {
            _tag: "Unavailable",
            reason: "agent_signed_out",
          } as const,
          tone: "waiting",
          words: "Codex signed out",
        },
        {
          readiness: { _tag: "Unavailable", reason: "unreachable" } as const,
          tone: "failed",
          words: "Unreachable",
        },
      ]) {
        const s = yield* cardWith();

        s.click(button("Check Potting shed Mac"))
          .resolve(CheckHand, {
            name: MAC,
            title: Title.make("Potting shed Mac"),
            status: READY,
            readiness,
          })
          .expect(slot("hand-check-notice"))
          .toHaveText(`Checked: ${words}`)
          .expect(
            Locator.inside(
              slot("hand-check-notice"),
              Locator.attr("data-tone", tone)
            )
          )
          .toExist();
      }
    })
  );

  it.effect("moves focus into what it opens and back to what opened it", () =>
    Effect.gen(function* () {
      const s = yield* cardWith();
      const editForm = { found: true };

      s.click(button("Remove Potting shed Mac"));
      assert.strictEqual(focusTarget(s), "Keep");
      s.resolve(HtmlCommand.Focus, { found: true }).click(button("Keep"));
      assert.strictEqual(focusTarget(s), "Remove Potting shed Mac");
      s.resolve(HtmlCommand.Focus, editForm)
        .click(button("Edit Potting shed Mac"))
        .childEmit(HandEditFormNoDeps, "edit:mac", HandEditEvents.Cancelled());
      assert.strictEqual(focusTarget(s), "Edit Potting shed Mac");
      s.resolve(HtmlCommand.Focus, editForm)
        .click(button("Edit Potting shed Mac"))
        .childEmit(HandEditFormNoDeps, "edit:mac", HandEditEvents.Saved());
      assert.strictEqual(focusTarget(s), "Edit Potting shed Mac");
      s.resolve(HtmlCommand.Focus, editForm);

      const form = yield* HtmlScene.make(HandEditFormNoDeps, {
        brainId: BRAIN_A,
        machine: machineOf(),
      });

      form.expectMount(slot("hand-edit"), FocusFirstField());
    })
  );

  it.effect("is removed once, however often it is confirmed", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(HandCardNoDeps, {
        brainId: BRAIN_A,
        machine: machineOf(),
        projects: [GARDEN],
      });

      story
        .send(HandCardMessage.AskedRemove())
        .resolve(HtmlCommand.Focus, { found: true })
        .send(HandCardMessage.ConfirmedRemove({ force: false }))
        .emitted(HandCardEvents.Removing())
        .keepPending(RemoveHand)
        .send(HandCardMessage.ConfirmedRemove({ force: false }))
        .expectExact(RemoveHand)
        .resolve(RemoveHand, { removed: true });
    })
  );

  it.effect("links the threads that keep it from being removed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HandCardNoDeps, {
        brainId: BRAIN_A,
        machine: machineOf(),
        projects: [GARDEN],
      });

      s.click(button("Remove Potting shed Mac"))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(slot("hand-remove"))
        .toHaveText(/keep their history, and nothing new can be sent/u)
        .click(button("Remove machine"))
        .expectExact(RemoveHand)
        .emitted(HandCardEvents.Removing())
        .fail(
          RemoveHand,
          new HandIsHeld({
            code: "hand_busy",
            message: "mac is working.",
            threadIds: [THREAD],
            unconfirmed: [],
          })
        )
        .expect(slot("hand-held"))
        .toHaveText(/Stop this thread first/u)
        .expect(slot("hand-remove-anyway"))
        .toBeAbsent()
        .loadFailed("sidebar", { _tag: "TimedOut" })
        .expect(HtmlLocator.role("link", { name: "A thread not in the list" }))
        .toExist()
        .click(HtmlLocator.role("link", { name: "A thread not in the list" }))
        .emitted(HandCardEvents.OpenedThread({ threadId: THREAD }));
    })
  );
});

const HOLD: HandHold = {
  code: "hand_unconfirmed",
  threadIds: [THREAD],
  unconfirmed: [THREAD],
};

const UNCONFIRMED = new HandIsHeld({
  ...HOLD,
  message: "mac has not confirmed; send force: true.",
});

describe("a hand with work it never confirmed", () => {
  it.effect("is removed only after a second, explicit yes", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HandCardNoDeps, {
        brainId: BRAIN_A,
        machine: machineOf(),
        projects: [GARDEN],
      });

      s.click(button("Remove Potting shed Mac"))
        .resolve(HtmlCommand.Focus, { found: true })
        .click(button("Remove machine"))
        .emitted(HandCardEvents.Removing())
        .fail(RemoveHand, UNCONFIRMED);
      assert.strictEqual(focusTarget(s), "Keep");
      s.resolve(HtmlCommand.Focus, { found: true })
        .loadFailed("sidebar", { _tag: "TimedOut" })
        .expect(slot("hand-remove"))
        .toBeAbsent()
        .expect(slot("hand-held"))
        .toHaveText(
          "Potting shed Mac has not confirmed how earlier work ended in this thread. Keep it until it answers, or remove it now without knowing.A thread not in the list"
        )
        .expect(slot("hand-remove-anyway"))
        .toHaveText(
          /Cairn stops trying to reach it\..*keep the outcome they have now.*stays unconfirmed/u
        )
        .click(button("Remove anyway"))
        .emitted(HandCardEvents.Removing())
        .expectExact(RemoveHand);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        request: { name: MAC, force: true },
      });

      s.resolve(RemoveHand, { removed: true })
        .expect(slot("hand-remove-anyway"))
        .toBeAbsent();
    })
  );

  it.effect("keeps its connection, and says forcing does not work there", () =>
    Effect.gen(function* () {
      const form = yield* HtmlScene.make(HandEditFormNoDeps, {
        brainId: BRAIN_A,
        machine: machineOf(),
      });

      form
        .expectMount(FocusFirstField())
        .type(field("SSH host"), "other.invalid")
        .click(button("Save"))
        .expectExact(UpdateHand)
        .emitted(HandEditEvents.Began())
        .fail(UpdateHand, UNCONFIRMED)
        .emitted(HandEditEvents.Held({ hold: HOLD }));

      const card = yield* HtmlScene.make(HandCardNoDeps, {
        brainId: BRAIN_A,
        machine: machineOf(),
        projects: [GARDEN],
      });

      card
        .click(button("Edit Potting shed Mac"))
        .childEmit(
          HandEditFormNoDeps,
          "edit:mac",
          HandEditEvents.Held({ hold: HOLD })
        )
        .loadFailed("sidebar", { _tag: "TimedOut" })
        .expect(slot("hand-held"))
        .toHaveText(/Forcing does not work for this change/u)
        .expect(slot("hand-remove-anyway"))
        .toBeAbsent()
        .childEmit(HandEditFormNoDeps, "edit:mac", HandEditEvents.Began())
        .expect(slot("hand-held"))
        .toBeAbsent();
    })
  );

  it.effect("counts its threads on the card", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HandCardNoDeps, {
        brainId: BRAIN_A,
        machine: { ...machineOf(), working: 2, unconfirmed: 1 },
        projects: [GARDEN],
      });

      s.expect(slot("hand-card")).toHaveText(
        /2 threads working.*1 thread not confirmed/u
      );
    })
  );
});

describe("the Machines section", () => {
  it.effect("goes on from Add a machine once the removed card is gone", () =>
    Effect.gen(function* () {
      for (const focusLost of [true, false]) {
        const s = yield* HtmlScene.make(MachinesSectionNoDeps, {
          brainId: BRAIN_A,
          brainName: "Attic",
        });

        s.loaded("machines", machinesView({ hands: [handLine()] }))
          .childEmit(HandCardNoDeps, "hand:mac", HandCardEvents.Removing())
          .loaded("machines", machinesView({}))
          .mounted(FocusWasLost(), focusLost);

        if (focusLost) {
          assert.strictEqual(focusTarget(s), "Add a machine");
          s.resolve(HtmlCommand.Focus, { found: true });
        }
      }
    })
  );

  it.effect("says what a machine is for while the brain has no hand", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MachinesSectionNoDeps, {
        brainId: BRAIN_A,
        brainName: "Attic",
      });

      s.loaded("machines", machinesView({ projects: [GARDEN] }))
        .expect(slot("brain-machine"))
        .toHaveText(/Attic.*This brain.*Garden\/home\/me\/garden/u)
        .expect(slot("no-hands"))
        .toExist()
        .expect(slot("hand-unsupported"))
        .toBeAbsent()
        .loaded("machines", machinesView({ hands: [handLine()] }))
        .expect(slot("no-hands"))
        .toBeAbsent()
        .expect(slot("hand-unsupported"))
        .toHaveText(/^Not on a hand yet: /u);
    })
  );
});
