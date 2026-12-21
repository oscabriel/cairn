import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  HANDS_BROWSE_FOLDERS_PATH,
  HANDS_REMOVE_PATH,
} from "@cairn/domain/HandRequests";
import { HandPath } from "@cairn/domain/Types";
import { NodeHttpPlatform, NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Fiber,
  Layer,
  Logger,
  Option,
  Predicate,
  Tracer,
} from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { AuthGate } from "../src/auth/AuthGate.ts";
import { peerToken } from "../src/auth/Tokens.ts";
import { SshProgram } from "../src/hand/HandLink.ts";
import {
  BROWSE_SCRIPT,
  browseFindingsOf,
  FOLDERS_LISTED,
  HandProbe,
  HandProbeLimit,
  LISTING_KEPT,
  LISTINGS_AT_ONCE,
} from "../src/hand/HandProbe.ts";
import type { Heard, ListedFolders } from "../src/hand/HandProbe.ts";
import { HandRegistry } from "../src/hand/HandRegistry.ts";
import { Hands } from "../src/hand/Hands.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { makeHandRoutes } from "../src/routes/HandRoutes.ts";
import {
  bearer,
  bootBrain,
  eventually,
  pairDevice,
  postJson,
  rawStatus,
} from "./EndToEndKit.ts";
import {
  comeBack,
  goOffline,
  HAND,
  handConfigFor,
  handsPost,
  handWorld,
  isRunning,
  refuseLinks,
} from "./HandKit.ts";
import type { Machine, ToolArgs } from "./HandKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const LIMIT = testLimit(60_000);

const PEER = "brain_browse_peer";

const PEER_SECRET = "p".repeat(43);

const HOSTILE = [
  "two  words ",
  " leading space",
  "it's",
  'say "hi"',
  "$(touch ran)",
  "`touch ran`",
  "$HOME",
  "back\\slash",
  "new\\nline",
  "%s %d",
  "a; touch ran;",
  "a && touch ran | cat > ran",
  "-rf",
  "--help",
  "*",
  "?[a-z]",
  "a\tb",
  "naïve café",
  "日本語 📁",
  "cairn-folders more yes",
];

interface Place {
  readonly dir: string;
  readonly home: string;
  readonly args: string;
  readonly ssh: string;
}

const place = Effect.gen(function* () {
  const dir = yield* tempDir("cairn-browse-");
  const home = path.join(dir, "home");
  const args = path.join(dir, "args");
  const ssh = path.join(dir, "ssh");

  mkdirSync(home);
  writeFileSync(
    ssh,
    [
      "#!/bin/sh",
      `export HOME='${home}'`,
      "echo 'Welcome back'",
      `printf '%s\\0' "$@" > '${args}'`,
      "for last; do :; done",
      'exec /bin/sh -c "$last"',
      "",
    ].join("\n")
  );
  chmodSync(ssh, 0o755);

  return { dir, home, args, ssh } satisfies Place;
});

const probeAt = ({ ssh }: Pick<Place, "ssh">, limit = Duration.seconds(20)) =>
  HandProbe.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(SshProgram, ssh),
        Layer.succeed(HandProbeLimit, limit)
      )
    )
  );

const browse = (
  at: Pick<Place, "ssh">,
  folder: Option.Option<string>,
  limit?: Duration.Duration
) =>
  Effect.gen(function* () {
    const probe = yield* HandProbe;

    return yield* probe.browse(
      "hand.invalid",
      Option.map(folder, (asked) => HandPath.make(asked))
    );
  }).pipe(Effect.provide(probeAt(at, limit)));

const beforeAnswering = (
  { ssh }: Pick<Place, "ssh">,
  lines: ReadonlyArray<string>
) =>
  Effect.sync(() => {
    writeFileSync(
      ssh,
      readFileSync(ssh, "utf-8").replace("#!/bin/sh\n", () =>
        ["#!/bin/sh", ...lines, ""].join("\n")
      )
    );
  });

const listed = (
  at: Pick<Place, "ssh">,
  folder?: string
): Effect.Effect<ListedFolders> =>
  Effect.flatMap(
    browse(at, Option.fromUndefinedOr(folder)),
    ({ folder: found }) =>
      found._tag === "Listed"
        ? Effect.succeed(found.listing)
        : Effect.die(new Error(`not listed: ${found._tag}`))
  );

const namesIn = ({ folders }: ListedFolders): ReadonlyArray<string> =>
  folders.map(({ name }) => name);

const SHELLS = [
  "/bin/sh",
  "/bin/dash",
  "/bin/bash",
  "/bin/zsh",
  "/usr/lib/initcpio/busybox",
].filter((file) => existsSync(file));

const heard = (records: ReadonlyArray<string>, code = 0): Heard => ({
  out: records.map((record) => `\0cairn-folders ${record}\0`).join(""),
  err: "",
  end: { _tag: "Exited", code },
});

describe("the folders on a hand", () => {
  it.live(
    "starts in the home folder there, with only its visible folders in a friendly order",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const elsewhere = path.join(at.dir, "elsewhere");

        mkdirSync(elsewhere);

        for (const name of ["music", "Archive", "code", ".config"]) {
          mkdirSync(path.join(at.home, name));
        }

        mkdirSync(path.join(at.home, "code", ".git"));
        writeFileSync(path.join(at.home, "notes.txt"), "private");
        symlinkSync(elsewhere, path.join(at.home, "linked"));
        symlinkSync(
          path.join(at.home, "notes.txt"),
          path.join(at.home, "file-link")
        );
        symlinkSync("/nowhere/at/all", path.join(at.home, "broken"));

        const found = yield* listed(at);
        const entry = (name: string, isRepo = false) => ({
          name,
          path: path.join(at.home, name),
          isRepo,
        });

        expect(found).toStrictEqual({
          path: at.home,
          parent: Option.some(at.dir),
          folders: [
            entry("Archive"),
            entry("code", true),
            entry("linked"),
            entry("music"),
          ],
          hasMore: false,
        });
        expect(
          namesIn(yield* listed(at, path.join(at.home, ".config")))
        ).toStrictEqual([]);
      }),
    LIMIT
  );

  it.live(
    "takes any name as a plain name, asked for or listed, and never puts it in the command",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const commands = new Set<string>();

        for (const name of HOSTILE) {
          mkdirSync(path.join(at.home, name, "inside"), { recursive: true });
        }

        const all = yield* listed(at);

        expect(namesIn(all).toSorted()).toStrictEqual(HOSTILE.toSorted());

        for (const { path: folder } of all.folders) {
          const found = yield* listed(at, folder);

          expect(found).toMatchObject({
            path: folder,
            parent: Option.some(at.home),
            folders: [{ name: "inside", path: `${folder}/inside` }],
          });
          commands.add(readFileSync(at.args, "utf-8"));
        }

        expect(commands.size).toBe(1);
        expect(readdirSync(at.home).toSorted()).toStrictEqual(
          HOSTILE.toSorted()
        );
        expect(readdirSync(at.dir).toSorted()).toStrictEqual([
          "args",
          "home",
          "ssh",
        ]);
      }),
    LIMIT
  );

  it.live(
    "leaves out a name no project folder can be linked by",
    () =>
      Effect.gen(function* () {
        const at = yield* place;

        for (const name of ["one\ntwo", "back\rhere", "\n", "plain"]) {
          mkdirSync(path.join(at.home, name));
        }

        mkdirSync(
          Buffer.concat([Buffer.from(`${at.home}/bad`), Buffer.from([0xff])])
        );

        const found = yield* listed(at);

        expect(namesIn(found)).toStrictEqual(["plain"]);
      }),
    LIMIT
  );

  it.live(
    "keeps the path as it was asked for, and settles dots by where they lead",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const real = path.join(at.dir, "disk", "code");
        const link = path.join(at.home, "code");

        mkdirSync(real, { recursive: true });
        symlinkSync(real, link);

        const pathsOf = Effect.fnUntraced(function* (folder: string) {
          const { path: shown, parent } = yield* listed(at, folder);

          return [shown, Option.getOrNull(parent)];
        });

        expect(yield* pathsOf(link)).toStrictEqual([link, at.home]);
        expect(yield* pathsOf(`${at.home}//code/`)).toStrictEqual([
          link,
          at.home,
        ]);
        expect(yield* pathsOf(`${link}/..`)).toStrictEqual([
          path.join(at.dir, "disk"),
          at.dir,
        ]);
        expect(yield* pathsOf("/")).toStrictEqual(["/", null]);
        expect((yield* listed(at, "/")).folders).toContainEqual({
          name: "usr",
          path: "/usr",
          isRepo: false,
        });
      }),
    LIMIT
  );

  it.live(
    "tells a missing folder, a file and a folder it may not read apart",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const shut = path.join(at.home, "shut");
        const sealed = path.join(at.home, "sealed");
        const file = path.join(at.home, "file");

        mkdirSync(path.join(shut, "inside"), { recursive: true });
        mkdirSync(sealed);
        writeFileSync(file, "");
        chmodSync(shut, 0o300);
        chmodSync(sealed, 0o400);

        const found = yield* Effect.forEach(
          [path.join(at.home, "gone"), file, shut, sealed],
          (folder) => browse(at, Option.some(folder))
        );

        chmodSync(shut, 0o700);
        chmodSync(sealed, 0o700);

        expect(
          found.map(({ report, folder }) => [report.reach, folder._tag])
        ).toStrictEqual([
          ["reachable", "Missing"],
          ["reachable", "NotDirectory"],
          ["reachable", "Unreadable"],
          ["reachable", "Unreadable"],
        ]);
      }),
    LIMIT
  );

  it.live(
    "says a folder is missing only when the machine can tell",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const tagsOf = (folders: ReadonlyArray<string>) =>
          Effect.forEach(folders, (folder) =>
            Effect.map(
              browse(at, Option.some(path.join(at.home, folder))),
              (found) => found.folder._tag
            )
          );
        const shut = ["noaccess", "noexec"];

        for (const name of shut) {
          mkdirSync(path.join(at.home, name, "in", "deep"), {
            recursive: true,
          });
        }

        symlinkSync(
          path.join(at.home, "noaccess", "in"),
          path.join(at.home, "way-in")
        );
        symlinkSync("/nowhere/at/all", path.join(at.home, "broken"));
        mkdirSync(path.join(at.home, "$(touch ran)"));
        writeFileSync(path.join(at.home, "file"), "");
        chmodSync(path.join(at.home, "noaccess"), 0o000);
        chmodSync(path.join(at.home, "noexec"), 0o444);

        const hidden = yield* tagsOf([
          "noaccess/in",
          "noaccess/in/deep",
          "noaccess/gone",
          "noaccess/x: No such file or directory",
          "noexec/in",
          "noexec/in/deep",
          "way-in",
        ]);
        const missing = yield* tagsOf([
          "gone",
          "gone/deeper",
          "gone: Permission denied",
          "$(touch ran)/-rf",
          "file/inside",
          "broken",
          "x".repeat(300),
        ]);

        for (const name of shut) {
          chmodSync(path.join(at.home, name), 0o700);
        }

        expect(hidden).toStrictEqual(hidden.map(() => "Unreadable"));
        expect(missing).toStrictEqual(missing.map(() => "Missing"));
        expect(existsSync(path.join(at.home, "ran"))).toBeFalsy();
      }),
    LIMIT
  );

  it.live(
    "lists a part of a very large folder and says there is more",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const name = "ü".repeat(120);
        const make = (from: number, to: number) => {
          for (let index = from; index < to; index += 1) {
            mkdirSync(path.join(at.home, `${name}${String(index)}`));
          }
        };

        make(0, FOLDERS_LISTED);

        const full = yield* listed(at);

        make(FOLDERS_LISTED, FOLDERS_LISTED * 3);

        const cut = yield* listed(at);

        expect([full.folders.length, full.hasMore]).toStrictEqual([
          FOLDERS_LISTED,
          false,
        ]);
        expect([cut.folders.length, cut.hasMore]).toStrictEqual([
          FOLDERS_LISTED,
          true,
        ]);
        expect(
          cut.folders.every((entry) => entry.name.startsWith(name))
        ).toBeTruthy();
      }),
    LIMIT
  );

  it.live(
    "stops waiting for a machine that hangs",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const bin = path.join(at.dir, "bin");

        mkdirSync(bin);
        writeFileSync(path.join(bin, "ls"), "#!/bin/sh\nexec sleep 60\n");
        chmodSync(path.join(bin, "ls"), 0o755);
        yield* beforeAnswering(at, [`export PATH='${bin}':"$PATH"`]);

        const found = yield* browse(at, Option.none(), Duration.seconds(1));

        expect(found).toStrictEqual({
          report: { reach: "reachable", detail: Option.none() },
          folder: { _tag: "Unfinished", timedOut: true },
        });
      }),
    LIMIT
  );

  it.live.each(SHELLS)("reads the same under %s", (shell) =>
    Effect.gen(function* () {
      const at = yield* place;

      for (const name of HOSTILE) {
        mkdirSync(path.join(at.home, name));
      }

      const said = spawnSync(
        shell,
        [
          ...(shell.endsWith("busybox") ? ["sh"] : []),
          ...(shell.endsWith("zsh") ? ["--emulate", "sh"] : []),
          "-c",
          BROWSE_SCRIPT,
        ],
        { encoding: "utf-8", input: `${at.home}\n` }
      );
      const { folder } = browseFindingsOf({
        out: said.stdout,
        err: said.stderr,
        end: { _tag: "Exited", code: said.status ?? -1 },
      });

      expect(
        folder._tag === "Listed" && namesIn(folder.listing).toSorted()
      ).toStrictEqual(HOSTILE.toSorted());
    })
  );

  it("never shows half an answer as a whole folder", () => {
    const start = ["reached yes", "asked /home/me", "folder found"];
    const lost = browseFindingsOf(heard([...start, "plain code"], 255));

    expect(lost.folder).toStrictEqual({ _tag: "Unfinished", timedOut: false });
    expect(
      browseFindingsOf(heard([...start, "plain code", "finished yes"])).folder
    ).toMatchObject({ _tag: "Listed", listing: { path: "/home/me" } });
    expect(
      browseFindingsOf(
        heard(["reached yes", "asked home", "folder found", "finished yes"])
      ).folder._tag
    ).toBe("Unfinished");
    expect(
      browseFindingsOf(heard([...start, "plain code", "finished no"])).folder
        ._tag
    ).toBe("Unfinished");
    expect(
      browseFindingsOf(heard([...start, "more no", "finished yes"])).folder
    ).toMatchObject({ _tag: "Listed", listing: { hasMore: false } });
  });

  it.live("shows no part of a real answer cut off at any point", () =>
    Effect.gen(function* () {
      const at = yield* place;

      for (const name of ["code", "finished yes", "日本語 📁"]) {
        mkdirSync(path.join(at.home, name));
      }

      const { stdout } = spawnSync("/bin/sh", ["-c", BROWSE_SCRIPT], {
        encoding: "utf-8",
        input: `${at.home}\n`,
      });
      const tagAt = (length: number, code: number) =>
        browseFindingsOf({
          out: stdout.slice(0, length),
          err: "",
          end: { _tag: "Exited", code },
        }).folder._tag;
      const cuts = Array.from({ length: stdout.length }, (_, length) => length);

      expect(stdout.endsWith("\0cairn-folders finished yes\0")).toBeTruthy();
      expect(tagAt(stdout.length, 0)).toBe("Listed");
      expect(
        cuts.filter(
          (length) =>
            tagAt(length, 0) !== "Unfinished" ||
            tagAt(length, 255) !== "Unfinished"
        )
      ).toStrictEqual([]);
    })
  );

  it.live(
    "takes a noisy login, and shows nothing of an answer that outgrows what is kept",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const banner = path.join(at.dir, "banner");

        mkdirSync(path.join(at.home, "code"));
        yield* beforeAnswering(at, [`cat '${banner}'`]);

        const said = spawnSync("/bin/sh", ["-c", BROWSE_SCRIPT], {
          encoding: "utf-8",
          input: `${at.home}\n`,
        }).stdout.length;
        const room = LISTING_KEPT - "Welcome back\n".length;
        const tagAfter = (length: number) =>
          Effect.gen(function* () {
            writeFileSync(banner, "#".repeat(length));

            return (yield* browse(at, Option.none())).folder._tag;
          });

        expect(yield* tagAfter(room - said)).toBe("Listed");
        expect(
          yield* Effect.forEach(
            [
              room - said + 1,
              room - said + "yes\0".length,
              room - said + "\0cairn-folders finished yes\0".length,
              room - 40,
              LISTING_KEPT * 2,
            ],
            tagAfter
          )
        ).toStrictEqual(Array.from({ length: 5 }, () => "Unfinished"));
      }),
    LIMIT
  );

  it.live(
    "asks for a few folders at a time, and lets the next in when one is done or dropped",
    () =>
      Effect.gen(function* () {
        const at = yield* place;
        const started = path.join(at.dir, "started");
        const go = path.join(at.dir, "go");

        mkdirSync(started);
        yield* beforeAnswering(at, [
          `echo $$ > '${started}'/$$`,
          `while [ ! -e '${go}' ]; do sleep 0.05; done`,
        ]);

        const running = Effect.sync(() =>
          readdirSync(started).map(Number).filter(isRunning)
        );
        const startedAre = (count: number) =>
          eventually(
            `${String(count)} started`,
            Effect.sync(() => readdirSync(started).length),
            (length) => length === count
          );

        yield* Effect.gen(function* () {
          const probe = yield* HandProbe;
          const ask = Effect.forkChild(
            probe.browse("hand.invalid", Option.none())
          );
          const held = yield* Effect.all(
            Array.from({ length: LISTINGS_AT_ONCE }, () => ask)
          );

          yield* startedAre(LISTINGS_AT_ONCE);

          const waiting = yield* Effect.all([ask, ask, ask]);

          yield* Effect.sleep(Duration.millis(300));
          yield* startedAre(LISTINGS_AT_ONCE);
          yield* Fiber.interruptAll([
            ...held.slice(0, 1),
            ...waiting.slice(0, 1),
          ]);
          yield* startedAre(LISTINGS_AT_ONCE + 1);
          yield* Effect.sleep(Duration.millis(300));
          expect(yield* running).toHaveLength(LISTINGS_AT_ONCE);
          writeFileSync(go, "");

          const found = yield* Effect.forEach(
            [...held.slice(1), ...waiting.slice(1)],
            Fiber.join
          );

          expect(found.map(({ folder }) => folder._tag)).toStrictEqual(
            found.map(() => "Listed")
          );
          yield* startedAre(LISTINGS_AT_ONCE + 2);
        }).pipe(Effect.provide(probeAt(at)));
      }),
    LIMIT
  );
});

const outcomeOf = ({
  status,
  body,
}: {
  readonly status: number;
  readonly body: unknown;
}) => [
  status,
  Predicate.hasProperty(body, "code") ? body.code : undefined,
  Predicate.hasProperty(body, "message") ? body.message : undefined,
];

interface Seen {
  readonly logs: Array<string>;
  readonly spans: Array<Tracer.NativeSpan>;
}

const watching =
  ({ logs, spans }: Seen) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(
        Logger.CurrentLoggers,
        new Set([
          Logger.map(Logger.formatJson, (line) => {
            logs.push(line);
          }),
        ])
      ),
      Effect.provideService(
        Tracer.Tracer,
        Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);

            spans.push(span);

            return span;
          },
        })
      )
    );

const failuresIn = ({ logs }: Seen): ReadonlyArray<string> =>
  logs.filter((line) => line.includes("a machine route failed"));

const statusesOf = ({ spans }: Seen, route: string): ReadonlyArray<unknown> =>
  spans.flatMap(({ attributes }) =>
    attributes.get("url.path") === route &&
    attributes.has("http.response.status_code")
      ? [attributes.get("http.response.status_code")]
      : []
  );

const linksOf = (machine: Machine): ReadonlyArray<number> =>
  readdirSync(machine.links).map(Number);

describe("the route that browses a hand", () => {
  it.live(
    "answers a device from the machine registered under the name",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const before = readdirSync(machine.dir).toSorted();
        const found = yield* handsPost(world, HANDS_BROWSE_FOLDERS_PATH, {
          name: HAND,
          folder: machine.dir,
        });
        const home = yield* handsPost(world, HANDS_BROWSE_FOLDERS_PATH, {
          name: HAND,
        });

        expect(found).toMatchObject({
          status: 200,
          body: {
            name: HAND,
            path: machine.dir,
            parent: path.dirname(machine.dir),
            hasMore: false,
          },
        });
        expect([
          JSON.stringify(found.body).includes(
            JSON.stringify({ name: "work", path: machine.work, isRepo: true })
          ),
          JSON.stringify(found.body).includes("stub.log"),
        ]).toStrictEqual([true, false]);
        expect(home).toMatchObject({
          status: 200,
          body: { path: process.env.HOME },
        });
        expect(readdirSync(machine.dir).toSorted()).toStrictEqual(before);
      }),
    testLimit(120_000)
  );

  it.live(
    "says why a folder cannot be shown, and takes only an absolute path on one line",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const ask = (body: ToolArgs) =>
          handsPost(world, HANDS_BROWSE_FOLDERS_PATH, { name: HAND, ...body });
        const shut = path.join(machine.dir, "shut");
        const missing = path.join(machine.dir, "missing");
        const file = path.join(machine.work, "README");

        mkdirSync(shut);
        chmodSync(shut, 0o000);

        const refusals = yield* Effect.forEach(
          [
            { folder: missing },
            { folder: file },
            { folder: shut },
            { name: "elsewhere" },
          ],
          ask
        );
        const bad = yield* Effect.forEach(
          [
            { folder: "work" },
            { folder: "~/work" },
            { folder: "" },
            { folder: "/a\nb" },
            { folder: `/${"a".repeat(1024)}` },
            { folder: null },
            { name: "-oProxyCommand=id" },
          ],
          ask
        );

        chmodSync(shut, 0o700);

        expect(refusals.map(outcomeOf)).toStrictEqual([
          [409, "folder_missing", `mac has no folder at ${missing}.`],
          [409, "folder_not_directory", `On mac, ${file} is not a folder.`],
          [
            409,
            "folder_unreadable",
            `mac does not let the brain read ${shut}. If the folder you want is inside it and can be read, type its path.`,
          ],
          [404, "hand_not_found", "No machine named elsewhere is registered."],
        ]);
        expect(bad.map((reply) => outcomeOf(reply).slice(0, 2))).toStrictEqual(
          bad.map(() => [400, "bad_request"])
        );
      }),
    testLimit(120_000)
  );

  it.live(
    "speaks plainly when the home folder there is the one that cannot be shown",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const home = path.join(machine.dir, "login-home");
        const ask = Effect.map(
          handsPost(world, HANDS_BROWSE_FOLDERS_PATH, { name: HAND }),
          outcomeOf
        );

        yield* beforeAnswering(machine, [`export HOME='${home}'`]);

        const missing = yield* ask;

        writeFileSync(home, "");

        const file = yield* ask;

        rmSync(home);
        mkdirSync(home, { mode: 0o000 });

        const shut = yield* ask;

        chmodSync(home, 0o700);
        yield* beforeAnswering(machine, [
          "printf '\\0cairn-folders reached yes\\0'",
          "exit 1",
        ]);

        const lost = yield* ask;

        expect([missing, file, shut, lost]).toStrictEqual([
          [409, "folder_missing", "The home folder on mac does not exist."],
          [
            409,
            "folder_not_directory",
            "On mac, the home folder's path leads to something that is not a folder.",
          ],
          [
            409,
            "folder_unreadable",
            "mac does not let the brain read the home folder. If the folder you want is inside it and can be read, type its path.",
          ],
          [
            502,
            "folder_unknown",
            "The brain could not list the home folder on mac. Try again.",
          ],
        ]);
      }),
    testLimit(120_000)
  );

  it.live(
    "ends its ssh when the device stops waiting, and reports no failure",
    () =>
      Effect.gen(function* () {
        const seen: Seen = { logs: [], spans: [] };
        const world = yield* handWorld().pipe(watching(seen));
        const { machine } = world;

        yield* beforeAnswering(machine, [
          `echo $$ > '${machine.links}'/$$`,
          "exec sleep 60",
        ]);

        const asking = yield* Effect.forkChild(
          Effect.promise(
            async (signal) =>
              await fetch(
                `${world.brain.server.baseUrl}${HANDS_BROWSE_FOLDERS_PATH}`,
                {
                  method: "POST",
                  signal,
                  headers: {
                    "content-type": "application/json",
                    ...bearer(world.device.token),
                  },
                  body: JSON.stringify({ name: HAND }),
                }
              )
          )
        );
        const [link = 0] = yield* eventually(
          "the ssh to start",
          Effect.sync(() => linksOf(machine)),
          (links) => links.length === 1
        );

        expect(isRunning(link)).toBeTruthy();
        yield* Fiber.interrupt(asking);
        yield* eventually(
          "the ssh to end",
          Effect.sync(() => isRunning(link)),
          (runs) => !runs,
          3000
        );

        const statuses = yield* eventually(
          "the request to end",
          Effect.sync(() => statusesOf(seen, HANDS_BROWSE_FOLDERS_PATH)),
          (ended) => ended.length === 1
        );

        expect(statuses).toStrictEqual([499]);
        expect(failuresIn(seen)).toStrictEqual([]);
      }),
    testLimit(120_000)
  );

  it.live(
    "still warns and answers 500 when something breaks",
    () =>
      Effect.gen(function* () {
        const seen: Seen = { logs: [], spans: [] };
        const brain = yield* bootBrain({
          dataDir: path.join(yield* tempDir("cairn-hand-broken-"), "brain"),
        });

        yield* Effect.addFinalizer(() => brain.stop);

        const device = yield* pairDevice(brain, "Phone");
        const reply = yield* Effect.gen(function* () {
          const routes = yield* makeHandRoutes;
          const request = HttpServerRequest.fromWeb(
            new Request(`http://brain.invalid${HANDS_BROWSE_FOLDERS_PATH}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                ...bearer(device.token),
              },
              body: JSON.stringify({ name: HAND }),
            })
          );

          return HttpServerResponse.toWeb(
            yield* Option.getOrThrow(routes(request, HANDS_BROWSE_FOLDERS_PATH))
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              NodeHttpPlatform.layer,
              Layer.succeed(AuthGate, brain.server.authGate),
              Layer.mock(DomainAccess, {}),
              Layer.mock(Hands, {}),
              Layer.mock(HandProbe, {}),
              Layer.mock(HandRegistry, {
                find: () => Effect.die(new Error("the store is broken")),
              })
            )
          ),
          watching(seen)
        );

        expect(reply.status).toBe(500);
        expect(
          yield* Effect.promise(async () => await reply.json())
        ).toStrictEqual({
          code: "hand_failed",
        });
        expect(failuresIn(seen)).toStrictEqual([
          expect.stringContaining("the store is broken"),
        ]);
      }),
    LIMIT
  );

  it.live(
    "asks nothing of a removed machine, or for a page from elsewhere",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const foreign = yield* rawStatus(
          `${world.brain.server.baseUrl}${HANDS_BROWSE_FOLDERS_PATH}`,
          {
            method: "POST",
            headers: {
              origin: "https://evil.example",
              "content-type": "application/json",
              ...bearer(world.device.token),
            },
            body: JSON.stringify({ name: HAND }),
          }
        );
        const removal = yield* handsPost(world, HANDS_REMOVE_PATH, {
          name: HAND,
        });
        const removed = yield* handsPost(world, HANDS_BROWSE_FOLDERS_PATH, {
          name: HAND,
        });

        expect([foreign, removal.status]).toStrictEqual([403, 200]);
        expect(outcomeOf(removed)).toStrictEqual([
          409,
          "hand_removed",
          "mac was removed. Register it again first.",
        ]);
        expect(linksOf(world.machine)).toStrictEqual([]);
      }),
    testLimit(120_000)
  );

  it.live(
    "never shows the brain's own folders for a machine it cannot reach, and works once it can",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const ask = handsPost(world, HANDS_BROWSE_FOLDERS_PATH, {
          name: HAND,
          folder: machine.dir,
        });

        yield* goOffline(machine);

        const offline = yield* ask;

        yield* comeBack(machine);

        const again = yield* ask;

        yield* refuseLinks(machine, "Host key verification failed.");

        const untrusted = yield* ask;

        expect(outcomeOf(offline)).toStrictEqual([
          502,
          "hand_unreachable",
          "The brain cannot reach mac over SSH. no route to host",
        ]);
        expect(again.status).toBe(200);
        expect(outcomeOf(untrusted).slice(0, 2)).toStrictEqual([
          502,
          "hand_untrusted",
        ]);
      }),
    testLimit(120_000)
  );

  it.live(
    "takes the machine from the registry alone, and answers only this brain's devices",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const code = yield* world.brain.server.authGate.issuePairingCode();

        yield* postJson(`${world.brain.server.baseUrl}/api/auth/pair`, {
          code: code.code,
          label: "Peer",
          peer: {
            brainId: PEER,
            name: "Peer",
            baseUrl: "http://127.0.0.1:9",
            secret: PEER_SECRET,
          },
        });

        const steered = yield* handsPost(world, HANDS_BROWSE_FOLDERS_PATH, {
          name: "elsewhere",
          ...handConfigFor(world.machine),
        });
        const asPeer = yield* handsPost(
          world,
          HANDS_BROWSE_FOLDERS_PATH,
          { name: HAND },
          peerToken(PEER, PEER_SECRET)
        );
        const unsigned = yield* postJson(
          `${world.brain.server.baseUrl}${HANDS_BROWSE_FOLDERS_PATH}`,
          { name: HAND }
        );

        expect(
          [steered, asPeer, unsigned].map(({ status }) => status)
        ).toStrictEqual([404, 403, 401]);
        expect(readdirSync(world.machine.links)).toStrictEqual([]);
      }),
    testLimit(120_000)
  );
});
