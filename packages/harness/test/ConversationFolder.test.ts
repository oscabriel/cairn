import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ConversationSpec } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Option, Ref } from "effect";

import { ConversationCwd } from "../src/pi/PiHarness.ts";
import { ProviderPlaceHook } from "../src/providers/ProviderPlace.ts";
import type { ProviderPlace } from "../src/providers/ProviderPlace.ts";
import {
  newFaux,
  permissionsOf,
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";

const THREAD = thread("thr_folder");

const folderSpec = (cwd: Option.Option<string>): ConversationSpec => ({
  ...specOf(THREAD, "/", permissionsOf("full-access"), "scratch"),
  workspace: { _tag: "ScratchDir", path: cwd },
});

const bashFolders = Effect.fnUntraced(function* (
  specs: (dir: string) => ReadonlyArray<ConversationSpec>
) {
  const faux = newFaux();
  const kit = yield* startKit({ faux });
  const { pi } = yield* kit.current;
  const dir = realpathSync(kit.dir);

  for (const name of ["one", "two"]) {
    mkdirSync(path.join(dir, name));
  }

  for (const [index, spec] of specs(dir).entries()) {
    yield* pi.createConversation(spec);
    faux.setResponses([
      toolTurn([["bash", { command: "pwd" }]]),
      textTurn("done"),
    ]);
    yield* runTurn(pi, THREAD, `req_${String(index)}`, "where");
  }

  return {
    dir,
    said: toolResultTexts(yield* pi.readEntries(THREAD)).map((text) =>
      text.trim()
    ),
  };
});

describe("a conversation's folder", () => {
  it.effect("follows the workspace it is opened again with", () =>
    Effect.gen(function* () {
      const { dir, said } = yield* bashFolders((at) => [
        folderSpec(Option.some(path.join(at, "one"))),
        folderSpec(Option.some(path.join(at, "two"))),
      ]);

      assert.deepStrictEqual(said, [
        path.join(dir, "one"),
        path.join(dir, "two"),
      ]);
    }).pipe(Effect.scoped)
  );

  it.effect("is given to a conversation that was opened with none", () =>
    Effect.gen(function* () {
      const { dir, said } = yield* bashFolders((at) => [
        folderSpec(Option.none()),
        folderSpec(Option.some(path.join(at, "two"))),
      ]);

      assert.deepStrictEqual(said, [
        "bash has no working directory for this thread, so it cannot run.",
        path.join(dir, "two"),
      ]);
    }).pipe(Effect.scoped)
  );

  it.effect("is not the source's for a fork whose workspace has none", () =>
    Effect.gen(function* () {
      const faux = newFaux();
      const kit = yield* startKit({ faux });
      const { pi } = yield* kit.current;
      const forked = thread("thr_folder_fork");

      yield* pi.createConversation(folderSpec(Option.some(kit.dir)));
      faux.setResponses([textTurn("first")]);
      yield* runTurn(pi, THREAD, "req_source", "hello");

      const at = (yield* pi.readEntries(THREAD)).at(-1);

      assert.isDefined(at);
      yield* pi.fork(THREAD, at.id, {
        ...folderSpec(Option.none()),
        threadId: forked,
      });
      faux.setResponses([
        toolTurn([["bash", { command: "pwd" }]]),
        textTurn("done"),
      ]);
      yield* runTurn(pi, forked, "req_fork", "where");

      assert.deepStrictEqual(toolResultTexts(yield* pi.readEntries(forked)), [
        "bash has no working directory for this thread, so it cannot run.",
      ]);
    }).pipe(Effect.scoped)
  );

  it.effect("is kept when the workspace it is opened again with has none", () =>
    Effect.gen(function* () {
      const { dir, said } = yield* bashFolders((at) => [
        folderSpec(Option.some(path.join(at, "one"))),
        folderSpec(Option.none()),
      ]);

      assert.deepStrictEqual(said, [
        path.join(dir, "one"),
        path.join(dir, "one"),
      ]);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "is kept, and nothing is opened, while the folder cannot be read",
    () =>
      Effect.gen(function* () {
        const readable = yield* Ref.make(true);
        const faux = newFaux();
        const kit = yield* startKit({ faux }).pipe(
          Effect.provideService(ConversationCwd, (spec) =>
            Effect.flatMap(Ref.get(readable), (reads) =>
              reads
                ? Effect.succeed(spec.workspace.path)
                : Effect.die("the project could not be read")
            )
          )
        );
        const { pi } = yield* kit.current;
        const dir = realpathSync(kit.dir);
        const unopened = [thread("thr_folder_new"), thread("thr_folder_copy")];

        yield* pi.createConversation(folderSpec(Option.some(dir)));
        faux.setResponses([textTurn("first")]);
        yield* runTurn(pi, THREAD, "req_first", "hello");

        const at = (yield* pi.readEntries(THREAD)).at(-1);

        assert.isDefined(at);
        yield* Ref.set(readable, false);

        const spec = folderSpec(Option.none());
        const refused = yield* Effect.forEach(
          [
            pi.createConversation(spec),
            pi.createConversation({ ...spec, threadId: unopened[0] ?? THREAD }),
            pi.fork(THREAD, at.id, {
              ...spec,
              threadId: unopened[1] ?? THREAD,
            }),
          ],
          (opening) => Effect.map(Effect.exit(opening), Exit.hasDies)
        );
        const missing = yield* Effect.forEach(unopened, (threadId) =>
          Effect.map(
            Effect.flip(pi.conversationOf(threadId)),
            ({ _tag }) => _tag
          )
        );

        faux.setResponses([
          toolTurn([["bash", { command: "pwd" }]]),
          textTurn("done"),
        ]);
        yield* runTurn(pi, THREAD, "req_after", "where");

        assert.deepStrictEqual(
          {
            refused,
            missing,
            said: toolResultTexts(yield* pi.readEntries(THREAD)).map((text) =>
              text.trim()
            ),
          },
          {
            refused: [true, true, true],
            missing: ["ThreadNotOpen", "ThreadNotOpen"],
            said: [dir],
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "leaves a conversation as it was when it cannot be read on opening it again",
    () =>
      Effect.gen(function* () {
        const readable = yield* Ref.make(true);
        const faux = newFaux();
        const kit = yield* startKit({ faux }).pipe(
          Effect.provideService(ConversationCwd, (spec) =>
            Effect.flatMap(Ref.get(readable), (reads) =>
              reads
                ? Effect.succeed(spec.workspace.path)
                : Effect.die("the project could not be read")
            )
          )
        );
        const { pi } = yield* kit.current;
        const spec = folderSpec(Option.some(realpathSync(kit.dir)));

        yield* pi.createConversation({
          ...spec,
          permissions: permissionsOf("read-only"),
        });
        yield* Ref.set(readable, false);

        const refused = yield* Effect.exit(pi.createConversation(spec));

        faux.setResponses([
          toolTurn([["write_file", { path: "stray", content: "stray" }]]),
          textTurn("done"),
        ]);
        yield* runTurn(pi, THREAD, "req_held", "write");

        assert.deepStrictEqual(
          {
            refused: Exit.hasDies(refused),
            written: existsSync(path.join(kit.dir, "stray")),
          },
          { refused: true, written: false }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "when there is none, every folder tool refuses and no provider is told of one",
    () =>
      Effect.gen(function* () {
        const told = yield* Ref.make<ReadonlyArray<ProviderPlace>>([]);
        const faux = newFaux();
        const kit = yield* startKit({ faux }).pipe(
          Effect.provideService(ProviderPlaceHook, (place) =>
            Ref.update(told, (all) => [...all, place])
          )
        );
        const { pi } = yield* kit.current;

        yield* pi.createConversation(folderSpec(Option.none()));
        faux.setResponses([
          toolTurn([
            ["bash", { command: "pwd" }],
            ["bash", { command: "pwd", background: true }],
            ["read_file", { path: "package.json" }],
            ["write_file", { path: "cairn-no-folder", content: "stray" }],
          ]),
          textTurn("done"),
        ]);
        yield* runTurn(pi, THREAD, "req_none", "where");

        assert.deepStrictEqual(
          {
            said: toolResultTexts(yield* pi.readEntries(THREAD)),
            told: yield* Ref.get(told),
            stray: [process.cwd(), tmpdir()].filter((at) =>
              existsSync(path.join(at, "cairn-no-folder"))
            ),
          },
          {
            said: [
              "bash has no working directory for this thread, so it cannot run.",
              "bash has no working directory for this thread, so it cannot start a background command.",
              "read_file has no working directory for this thread, so it cannot run.",
              "write_file has no working directory for this thread, so it cannot run.",
            ],
            told: [],
            stray: [],
          }
        );
      }).pipe(Effect.scoped)
  );
});
