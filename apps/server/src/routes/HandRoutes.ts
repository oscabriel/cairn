import {
  ClearHandFolder,
  Hand,
  handConfigOf,
  RegisterHand,
  RemoveHand,
  SetHandFolder,
  UpdateHand,
} from "@cairn/domain/aggregates/Hand";
import { Project } from "@cairn/domain/aggregates/Project";
import { shownTitleOf, Thread } from "@cairn/domain/aggregates/Thread";
import { CurrentActor } from "@cairn/domain/Auth";
import type { Actor } from "@cairn/domain/Auth";
import {
  ClearHandFolderRequest,
  DiscoverHandRequest,
  HandAnswer,
  HandCheckAnswer,
  HandDiscovery,
  HandFolderAnswer,
  HANDS_CHECK_PATH,
  HANDS_CLEAR_FOLDER_PATH,
  HANDS_DISCOVER_PATH,
  HANDS_PROBE_PATH,
  HANDS_REGISTER_PATH,
  HANDS_REMOVE_PATH,
  HANDS_SET_FOLDER_PATH,
  HANDS_UPDATE_PATH,
  NamedHandRequest,
  ProbeHandRequest,
  RegisterHandRequest,
  RemoveHandRequest,
  SetHandFolderRequest,
  UpdateHandRequest,
} from "@cairn/domain/HandRequests";
import type { HandRefusalCode } from "@cairn/domain/HandRequests";
import {
  HAND_TITLE_RULE,
  handReadinessOf,
  HandTitle,
  machineText,
  sameHandConfig,
  threadsText,
} from "@cairn/domain/HandStatus";
import type {
  HandConfig,
  HandReport,
  HandStatus,
} from "@cairn/domain/HandStatus";
import type { HandName, Title } from "@cairn/domain/Types";
import type { HandLedgerError } from "@cairn/harness/hands/HandLedger";
import { DateTime, Effect, Option, Result, Schema } from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import { HandProbe } from "../hand/HandProbe.ts";
import type { FolderFinding } from "../hand/HandProbe.ts";
import { HandRegistry } from "../hand/HandRegistry.ts";
import type { NamedHand } from "../hand/HandRegistry.ts";
import { Hands } from "../hand/Hands.ts";
import type { HandBusy } from "../hand/Hands.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { actorOf } from "./Guard.ts";
import { firstRoute, json, readBody, refuse, route } from "./Http.ts";
import type { Response, Route } from "./Http.ts";

class HandRefused extends Schema.TaggedError<HandRefused>()("HandRefused", {
  status: Schema.Int,
  code: Schema.String,
  message: Schema.String,
}) {}

const TitleSent = Schema.Struct({ title: Schema.String });

const TAKES_TITLE: ReadonlySet<string> = new Set([
  HANDS_REGISTER_PATH,
  HANDS_UPDATE_PATH,
]);

const isHandTitle = Schema.is(HandTitle);

const refusing = (
  status: number,
  code: HandRefusalCode,
  message: string
): HandRefused => new HandRefused({ status, code, message });

const unknownHand = (name: HandName): HandRefused =>
  refusing(404, "hand_not_found", `No machine named ${name} is registered.`);

const removedHand = (machine: string): HandRefused =>
  refusing(
    409,
    "hand_removed",
    `${machine} was removed. Register it again first.`
  );

const changedHand = (name: HandName): HandRefused =>
  refusing(
    409,
    "hand_changed",
    `${name}'s settings changed during the check, so nothing was saved. Try again.`
  );

const takenName = (
  name: HandName,
  earlierHost: HandConfig["host"]
): HandRefused =>
  refusing(
    409,
    "hand_name_taken",
    `${name} was the machine at ${earlierHost}, and earlier threads still name it, so it cannot mean another machine. Use another name. If this is the same machine at a new address, register it as ${earlierHost} first, then change its address.`
  );

const reachProblem = (
  what: string,
  { reach, detail }: HandReport
): Option.Option<HandRefused> => {
  const because = Option.match(detail, {
    onNone: () => "",
    onSome: (said) => ` ${said}`,
  });

  switch (reach) {
    case "reachable": {
      return Option.none();
    }
    case "unreachable": {
      return Option.some(
        refusing(
          502,
          "hand_unreachable",
          `The brain cannot reach ${what} over SSH, so nothing was saved.${because}`
        )
      );
    }
    case "untrusted": {
      return Option.some(
        refusing(
          502,
          "hand_untrusted",
          `SSH between the brain and ${what} is not trusted, so nothing was saved.${because}`
        )
      );
    }
    case "unknown": {
      return Option.some(
        refusing(
          502,
          "hand_unknown",
          `The brain could not tell whether ${what} can be reached, so nothing was saved.${because}`
        )
      );
    }
    default: {
      return reach satisfies never;
    }
  }
};

const reached = (what: string, report: HandReport) =>
  Option.match(reachProblem(what, report), {
    onNone: () => Effect.void,
    onSome: (refused) => Effect.fail(refused),
  });

const folderFound = (
  machine: string,
  folder: string,
  finding: FolderFinding
) => {
  switch (finding._tag) {
    case "Found": {
      return Effect.succeed(finding.info);
    }
    case "Missing": {
      return Effect.fail(
        refusing(
          409,
          "folder_missing",
          `${folder} does not exist on ${machine}, so nothing was saved.`
        )
      );
    }
    case "NotDirectory": {
      return Effect.fail(
        refusing(
          409,
          "folder_not_directory",
          `${folder} on ${machine} is not a folder, so nothing was saved.`
        )
      );
    }
    case "Unknown": {
      return Effect.fail(
        refusing(
          502,
          "folder_unknown",
          `The brain could not check ${folder} on ${machine}, so nothing was saved. Try again.`
        )
      );
    }
    default: {
      return finding satisfies never;
    }
  }
};

const busyResponse = (
  machine: string,
  { threadIds, unconfirmed }: HandBusy,
  titles: ReadonlyArray<Option.Option<Title>>
): Response =>
  threadIds.length > 0
    ? json(
        {
          code: "hand_busy" satisfies HandRefusalCode,
          message: `Work on ${machine} is starting or has not ended in ${threadsText(titles)}, so it cannot be changed or removed now. Stop the work or wait for it to end.`,
          threadIds,
          unconfirmed,
        },
        409
      )
    : json(
        {
          code: "hand_unconfirmed" satisfies HandRefusalCode,
          message: `${machine} has not confirmed the end of earlier work in ${threadsText(titles)}, so it cannot be changed or removed now. Wait until it answers. If it never will, remove it with force: true; Cairn then stops following that work, and its recorded outcome stays as it is.`,
          threadIds: unconfirmed,
          unconfirmed,
        },
        409
      );

const encodeCheck = Schema.encodeSync(HandCheckAnswer);

const encodeDiscovery = Schema.encodeSync(HandDiscovery);

const encodeHand = Schema.encodeSync(HandAnswer);

const encodeFolder = Schema.encodeSync(HandFolderAnswer);

const answerOf = (name: HandName, title: Title, status: HandStatus): Response =>
  json(encodeHand({ name, title, status, readiness: handReadinessOf(status) }));

const statusOf = (report: HandReport): Effect.Effect<HandStatus> =>
  Effect.map(DateTime.now, (now) => ({
    ...report,
    checkedAt: Option.some(now),
  }));

const changed = (event: string, name: HandName) =>
  Effect.logInfo("a hand's registration changed").pipe(
    Effect.annotateLogs({ event, hand: name })
  );

export const makeHandRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const hands = yield* Hands;
  const registry = yield* HandRegistry;
  const probe = yield* HandProbe;

  const machineOf = (name: HandName) =>
    Effect.map(registry.find(name), (hand) =>
      machineText(
        name,
        hand._tag === "Absent" ? Option.none() : Option.some(hand.title)
      )
    );

  const titlesOf = (threadIds: HandBusy["threadIds"]) =>
    access.run(
      Effect.gen(function* () {
        const threads = yield* Thread;

        return yield* Effect.forEach(threadIds, (threadId) =>
          Effect.map(threads.get(threadId), shownTitleOf)
        );
      })
    );

  const named = Effect.fn("HandRoutes.named")(function* (name: HandName) {
    const hand = yield* registry.find(name);

    if (hand._tag === "Absent") {
      return yield* unknownHand(name);
    }

    return hand._tag === "Removed"
      ? yield* removedHand(machineText(name, Option.some(hand.title)))
      : ({ name, hand } satisfies NamedHand);
  });

  const send = (
    actor: Actor,
    name: HandName,
    command:
      | RegisterHand
      | UpdateHand
      | RemoveHand
      | SetHandFolder
      | ClearHandFolder
  ) =>
    access
      .run(
        Effect.gen(function* () {
          const aggregate = yield* Hand;

          yield* aggregate.send(command);
        }).pipe(Effect.provideService(CurrentActor, actor))
      )
      .pipe(
        Effect.catchTags({
          HandExists: () =>
            Effect.fail(
              refusing(
                409,
                "hand_exists",
                `A machine named ${name} is registered already.`
              )
            ),
          HandNameTaken: ({ host }) => Effect.fail(takenName(name, host)),
          HandNotFound: () => Effect.fail(unknownHand(name)),
          HandAlreadyRemoved: () =>
            Effect.flatMap(machineOf(name), (machine) =>
              Effect.fail(removedHand(machine))
            ),
          HandUnverified: () => Effect.fail(changedHand(name)),
          Forbidden: () =>
            Effect.fail(
              new HandRefused({
                status: 403,
                code: "forbidden",
                message: "Only this brain's own devices may do this.",
              })
            ),
        })
      );

  const handRoute = <
    S extends Schema.Top & { readonly DecodingServices: never },
  >(
    path: string,
    schema: S,
    wanted: string,
    act: (
      actor: Actor,
      body: S["Type"]
    ) => Effect.Effect<Response, HandRefused | HandBusy | HandLedgerError>
  ): Route =>
    route("POST", path, (request) =>
      Effect.gen(function* () {
        const actor = yield* actorOf(gate, request, "device");

        if (Result.isFailure(actor)) {
          return actor.failure;
        }

        const body = yield* readBody(request, schema);

        if (Option.isNone(body)) {
          const sent = yield* readBody(request, TitleSent);

          return refuse(
            400,
            "bad_request",
            TAKES_TITLE.has(path) &&
              Option.exists(sent, ({ title }) => !isHandTitle(title))
              ? HAND_TITLE_RULE
              : `Send ${wanted}.`
          );
        }

        return yield* act(actor.success, body.value).pipe(
          Effect.catchTags({
            HandRefused: ({ status, code, message }) =>
              Effect.succeed(refuse(status, code, message)),
            HandBusy: (busy) =>
              Effect.gen(function* () {
                const { threadIds, unconfirmed } = busy;
                const titles = yield* titlesOf(
                  threadIds.length > 0 ? threadIds : unconfirmed
                );

                return busyResponse(yield* machineOf(busy.hand), busy, titles);
              }),
          })
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("a machine route failed", cause).pipe(
            Effect.annotateLogs({ path }),
            Effect.as(refuse(500, "hand_failed"))
          )
        )
      )
    );

  const probeHost = handRoute(
    HANDS_PROBE_PATH,
    ProbeHandRequest,
    "{ host, runtime, agent } with the SSH host and the absolute paths there",
    (_, config) =>
      Effect.gen(function* () {
        const { report } = yield* probe.check(config, Option.none());
        const status = yield* statusOf(report);

        return json(
          encodeCheck({ status, readiness: handReadinessOf(status) })
        );
      })
  );

  const discover = handRoute(
    HANDS_DISCOVER_PATH,
    DiscoverHandRequest,
    "{ host } with the SSH host",
    (_, { host }) =>
      Effect.map(probe.discover(host), (found) => json(encodeDiscovery(found)))
  );

  const unlessNameTaken = Effect.fn("HandRoutes.unlessNameTaken")(function* (
    name: HandName,
    host: HandConfig["host"]
  ) {
    const hand = yield* registry.find(name);

    yield* hand._tag === "Removed" && hand.host !== host
      ? Effect.fail(takenName(name, hand.host))
      : Effect.void;
  });

  const register = handRoute(
    HANDS_REGISTER_PATH,
    RegisterHandRequest,
    "{ name, title, host, runtime, agent } with a short lower-case name, the SSH host and the absolute paths there",
    (actor, { name, title, ...config }) =>
      Effect.gen(function* () {
        yield* unlessNameTaken(name, config.host);

        const { report } = yield* probe.check(config, Option.none());

        yield* reached(config.host, report);
        yield* send(
          actor,
          name,
          new RegisterHand({ hand: name, title, config, report })
        );
        yield* changed("hand.registered", name);

        return answerOf(name, title, yield* statusOf(report));
      })
  );

  const update = handRoute(
    HANDS_UPDATE_PATH,
    UpdateHandRequest,
    "{ name } with any of title, host, runtime, agent and home",
    (actor, { name, title: wanted, ...fields }) =>
      Effect.gen(function* () {
        const { hand } = yield* named(name);
        const before = handConfigOf(hand);
        const config: HandConfig = { ...before, ...fields };
        const title = wanted ?? hand.title;

        if (sameHandConfig(before, config)) {
          yield* send(
            actor,
            name,
            new UpdateHand({
              hand: name,
              title: Option.fromUndefinedOr(wanted),
              config,
              report: Option.none(),
            })
          );

          return answerOf(name, title, hand.status);
        }

        yield* hands.whileIdle(name, Effect.void);

        const { report } = yield* probe.check(config, Option.none());

        yield* reached(config.host, report);
        yield* hands.whileIdle(
          name,
          send(
            actor,
            name,
            new UpdateHand({
              hand: name,
              title: Option.fromUndefinedOr(wanted),
              config,
              report: Option.some(report),
            })
          )
        );
        yield* changed("hand.updated", name);

        return answerOf(name, title, yield* statusOf(report));
      })
  );

  const remove = handRoute(
    HANDS_REMOVE_PATH,
    RemoveHandRequest,
    "{ name }, with force: true to remove a machine that will never confirm its earlier work",
    (actor, { name, force }) =>
      Effect.gen(function* () {
        const removal = send(actor, name, new RemoveHand({ hand: name }));

        yield* force === true
          ? hands.removing(name, removal)
          : hands.whileIdle(name, removal);
        yield* changed("hand.removed", name);

        return json({ removed: true });
      })
  );

  const check = handRoute(
    HANDS_CHECK_PATH,
    NamedHandRequest,
    "{ name }",
    (_, { name }) =>
      Effect.gen(function* () {
        const { hand, status } = yield* registry.check(
          yield* named(name),
          Option.none()
        );

        return answerOf(name, hand.title, status);
      })
  );

  const isFolderProject = (projectId: SetHandFolder["projectId"]) =>
    access.run(
      Effect.gen(function* () {
        const projects = yield* Project;
        const project = yield* projects.get(projectId);

        return project._tag === "Active" && !project.isScratch;
      })
    );

  const setFolder = handRoute(
    HANDS_SET_FOLDER_PATH,
    SetHandFolderRequest,
    "{ name, projectId, folder } with the folder's absolute path on that machine",
    (actor, { name, projectId, folder }) =>
      Effect.gen(function* () {
        const held = yield* named(name);
        const machine = machineText(name, Option.some(held.hand.title));

        if (!(yield* isFolderProject(projectId))) {
          return yield* refusing(
            404,
            "project_not_found",
            "This brain has no such project with a folder."
          );
        }

        const checked = yield* registry.check(held, Option.some(folder));

        yield* reached(machine, checked.status);

        const found = yield* folderFound(machine, folder, checked.folder);

        yield* send(
          actor,
          name,
          new SetHandFolder({
            hand: name,
            projectId,
            config: handConfigOf(held.hand),
            found,
          })
        );
        yield* changed("hand.folder_set", name);

        return json(encodeFolder({ name, projectId, found }));
      })
  );

  const clearFolder = handRoute(
    HANDS_CLEAR_FOLDER_PATH,
    ClearHandFolderRequest,
    "{ name, projectId }",
    (actor, { name, projectId }) =>
      Effect.gen(function* () {
        yield* send(
          actor,
          name,
          new ClearHandFolder({ hand: name, projectId })
        );
        yield* changed("hand.folder_cleared", name);

        return json({ cleared: true });
      })
  );

  return firstRoute([
    probeHost,
    discover,
    register,
    update,
    remove,
    check,
    setFolder,
    clearFolder,
  ]) satisfies Route;
});
