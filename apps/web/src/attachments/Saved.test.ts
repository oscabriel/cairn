import { AttachmentId } from "@cairn/protocol/Ids";
import { describe, expect, it } from "@effect/vitest";
import { Array, Duration, Effect, Layer, Option, Predicate } from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";

import {
  DiscardAttachment,
  LoadSaved,
  SaveReady,
  UploadAttachment,
} from "./Command.ts";
import { Message } from "./Message.ts";
import { AttachmentStatus, initial } from "./Model.ts";
import type { Model } from "./Model.ts";
import {
  loadSaved,
  RESTORE_WINDOW_MS,
  SAVED_ATTACHMENTS_KEY,
  saveSaved,
} from "./Saved.ts";
import type { SavedAttachments } from "./Saved.ts";
import { clearSent, readyIds, restore, update } from "./Update.ts";
import type { UpdateReturn } from "./Update.ts";
import { isRetryableAnswer } from "./UploadQueue.ts";

const ref = (id: string) => ({
  id: AttachmentId.make(id),
  name: `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 10,
  kind: "image" as const,
  sha256: "a".repeat(64),
});

const storedSaved = Effect.map(loadSaved, ({ value }) => value);

const save = (base: SavedAttachments, saved: SavedAttachments) =>
  Effect.flatMap(loadSaved, ({ read }) =>
    Effect.map(
      saveSaved(base, read, saved),
      Option.map(({ value }) => value)
    )
  );

describe("saved attachments", () => {
  it.effect(
    "keep one this build cannot read, write it back, and let this build remove it by its id",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        yield* save({}, { "thread:t1": [ref("att_a"), ref("att_b")] });

        const text = (yield* store.get(SAVED_ATTACHMENTS_KEY)) ?? "";

        const newer = text.replace(
          /(?<head>"id":"att_b"[^}]*"kind":)"image"/u,
          '$<head>"video"'
        );

        yield* store.set(SAVED_ATTACHMENTS_KEY, newer);

        const read = yield* storedSaved;

        yield* save(read, { ...read, "thread:t2": [ref("att_c")] });

        const kept = yield* store.get(SAVED_ATTACHMENTS_KEY);

        yield* save(
          { ...read, "thread:t1": [ref("att_a"), ref("att_b")] },
          read
        );

        const removed = yield* store.get(SAVED_ATTACHMENTS_KEY);

        expect({
          changed: newer !== text,
          read: read["thread:t1"]?.map(({ id }) => id),
          kept: kept?.includes('"kind":"video"'),
          keptC: kept?.includes("att_c"),
          removed: removed?.includes("att_b"),
        }).toStrictEqual({
          changed: true,
          read: ["att_a"],
          kept: true,
          keptC: true,
          removed: false,
        });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect("are not restored once the brain's sweep has passed", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_760_000_000_000);
      yield* save({}, { "thread:t1": [ref("att_old")] });
      yield* TestClock.adjust(Duration.hours(2));
      yield* save(
        { "thread:t1": [ref("att_old")] },
        { "thread:t1": [ref("att_old"), ref("att_new")] }
      );

      expect(
        (yield* storedSaved)["thread:t1"]?.map(({ id }) => id)
      ).toStrictEqual(["att_old", "att_new"]);

      yield* TestClock.adjust(Duration.millis(RESTORE_WINDOW_MS - 1000));

      expect(
        (yield* storedSaved)["thread:t1"]?.map(({ id }) => id)
      ).toStrictEqual(["att_new"]);

      const held = {
        "thread:t1": [ref("att_old"), ref("att_new")],
      };

      const stored = yield* save(held, held);

      expect(
        Option.map(stored, (saved) => saved["thread:t1"]?.map(({ id }) => id))
      ).toStrictEqual(Option.some(["att_new"]));
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );
});

const commandLayers = Layer.mergeAll(
  SaveReady.layer,
  LoadSaved.layer,
  DiscardAttachment.toLayer(() => Effect.succeed(Message.CompletedDiscard())),
  UploadAttachment.toLayer(({ localId }) =>
    Effect.succeed(
      Message.FailedUpload({
        localId,
        reason: "No connection in this test.",
        retryable: false,
        pasteToRequestMs: Option.none(),
      })
    )
  )
);

const answerOf = (command: UpdateReturn["commands"][number]) =>
  Predicate.isTagged(command, "Effect")
    ? Effect.asSome(command.effect)
    : Effect.succeedNone;

const runSaves = (result: { readonly commands: UpdateReturn["commands"] }) =>
  Effect.forEach(result.commands, answerOf).pipe(
    Effect.map(Array.getSomes),
    Effect.provide(commandLayers)
  );

const refusingStore = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;

  return KeyValueStore.make({
    ...store,
    set: (key) =>
      Effect.fail(
        new KeyValueStore.KeyValueStoreError({
          message: "quota exceeded",
          method: "set",
          key,
        })
      ),
  });
});

const answeredIn = (
  tab: Model,
  answers: ReadonlyArray<Message>,
  context: { readonly draftKey: Option.Option<string> }
) => {
  let model = tab;

  for (const answer of answers) {
    ({ model } = update(model, context, answer));
  }

  return model;
};

const localIdOf = (tab: Model, id: string) =>
  tab.items.find(
    ({ status }) => AttachmentStatus.is("Ready")(status) && status.ref.id === id
  )?.localId ?? "";

describe("saved attachments in two tabs", () => {
  it.effect("keep each other's attachments", () =>
    Effect.gen(function* () {
      const tabB = { ...initial, loaded: true };
      const tabA = { ...initial, loaded: true };

      yield* runSaves(restore(tabA, "thread:a", [ref("att_a")]));
      yield* runSaves(restore(tabB, "thread:b", [ref("att_b")]));

      const stored = yield* storedSaved;

      expect({
        a: stored["thread:a"]?.map(({ id }) => id),
        b: stored["thread:b"]?.map(({ id }) => id),
      }).toStrictEqual({ a: ["att_a"], b: ["att_b"] });
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "show the attachments another tab saved, and drop the ones it removed",
    () =>
      Effect.gen(function* () {
        const hear = (tab: Model) =>
          Effect.gen(function* () {
            const told = update(
              tab,
              {
                draftKey: Option.none(),
              },
              Message.ChangedStoredAttachments()
            );

            const [answer] = yield* runSaves(told);

            return answer === undefined
              ? told.model
              : update(told.model, { draftKey: Option.none() }, answer).model;
          });

        const restored = restore({ ...initial, loaded: true }, "thread:a", [
          ref("att_a"),
        ]);

        const [answer] = yield* runSaves(restored);

        const tabA =
          answer === undefined
            ? restored.model
            : update(restored.model, { draftKey: Option.none() }, answer).model;

        const heard = yield* hear({ ...initial, loaded: true });

        yield* runSaves(clearSent(tabA, "thread:a"));

        const heardAgain = yield* hear(heard);

        expect({
          heard: readyIds(heard, "thread:a"),
          heardAgain: readyIds(heardAgain, "thread:a"),
        }).toStrictEqual({ heard: ["att_a"], heardAgain: [] });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "keep an attachment another tab's write dropped because it read storage before it was saved",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        const restored = restore({ ...initial, loaded: true }, "thread:a", [
          ref("att_a"),
        ]);

        const [answer] = yield* runSaves(restored);

        const tabA =
          answer === undefined
            ? restored.model
            : update(restored.model, { draftKey: Option.none() }, answer).model;

        yield* store.remove(SAVED_ATTACHMENTS_KEY);
        yield* runSaves(
          restore({ ...initial, loaded: true }, "thread:b", [ref("att_b")])
        );

        const told = update(
          tabA,
          {
            draftKey: Option.none(),
          },
          Message.ChangedStoredAttachments()
        );

        const [heardAnswer] = yield* runSaves(told);

        const heard =
          heardAnswer === undefined
            ? told.model
            : update(told.model, { draftKey: Option.none() }, heardAnswer)
                .model;

        const stored = yield* storedSaved;

        expect({
          tray: readyIds(heard, "thread:a"),
          a: stored["thread:a"]?.map(({ id }) => id),
          b: stored["thread:b"]?.map(({ id }) => id),
        }).toStrictEqual({ tray: ["att_a"], a: ["att_a"], b: ["att_b"] });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );
});

describe("saved attachments in one tab", () => {
  it.effect(
    "stay gone once a send clears the tray before the last attachment's save answers",
    () =>
      Effect.gen(function* () {
        const inA = { draftKey: Option.some("thread:a") };

        const answered = (tab: Model, answers: ReadonlyArray<Message>) => {
          let model = tab;

          for (const answer of answers) {
            ({ model } = update(model, inA, answer));
          }

          return model;
        };

        const first = restore({ ...initial, loaded: true }, "thread:a", [
          ref("att_a"),
        ]);

        const saved = answered(first.model, yield* runSaves(first));

        const second = restore(saved, "thread:a", [ref("att_b")]);
        const sent = clearSent(second.model, "thread:a");

        const secondAnswers = yield* runSaves(second);
        const sentAnswers = yield* runSaves(sent);

        const tab = answered(sent.model, [...secondAnswers, ...sentAnswers]);
        const stored = yield* storedSaved;

        expect({
          tray: readyIds(tab, "thread:a"),
          stored: stored["thread:a"]?.map(({ id }) => id) ?? [],
        }).toStrictEqual({ tray: [], stored: [] });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  const leaves = {
    sent: (tab: Model) => clearSent(tab, "thread:a"),
    removed: (tab: Model) =>
      update(
        tab,
        { draftKey: Option.some("thread:a") },
        Message.ClickedRemove({ localId: tab.items[0]?.localId ?? "" })
      ),
  };

  it.effect.each(["sent", "removed"] as const)(
    "stay gone once storage refused the save that took one out (%s)",
    (how) =>
      Effect.gen(function* () {
        const inA = { draftKey: Option.some("thread:a") };
        const store = yield* KeyValueStore.KeyValueStore;

        const full = KeyValueStore.make({
          ...store,
          set: (key) =>
            Effect.fail(
              new KeyValueStore.KeyValueStoreError({
                message: "quota exceeded",
                method: "set",
                key,
              })
            ),
        });

        const answered = (tab: Model, answers: ReadonlyArray<Message>) => {
          let model = tab;

          for (const answer of answers) {
            ({ model } = update(model, inA, answer));
          }

          return model;
        };

        const first = restore({ ...initial, loaded: true }, "thread:a", [
          ref("att_a"),
        ]);

        const saved = answered(first.model, yield* runSaves(first));

        const left = leaves[how](saved);

        const refused = answered(
          left.model,
          yield* runSaves(left).pipe(
            Effect.provideService(KeyValueStore.KeyValueStore, full)
          )
        );

        const told = update(refused, inA, Message.ChangedStoredAttachments());
        const tab = answered(told.model, yield* runSaves(told));
        const stored = yield* storedSaved;

        expect({
          tray: readyIds(tab, "thread:a"),
          stored: stored["thread:a"]?.map(({ id }) => id) ?? [],
        }).toStrictEqual({ tray: [], stored: [] });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect.each(["sent", "removed"] as const)(
    "stay gone when a later save, asked before the refusal answered, is written (%s)",
    (how) =>
      Effect.gen(function* () {
        const inA = { draftKey: Option.some("thread:a") };
        const store = yield* KeyValueStore.KeyValueStore;

        const full = KeyValueStore.make({
          ...store,
          set: (key) =>
            Effect.fail(
              new KeyValueStore.KeyValueStoreError({
                message: "quota exceeded",
                method: "set",
                key,
              })
            ),
        });

        const answered = (tab: Model, answers: ReadonlyArray<Message>) => {
          let model = tab;

          for (const answer of answers) {
            ({ model } = update(model, inA, answer));
          }

          return model;
        };

        const first = restore({ ...initial, loaded: true }, "thread:a", [
          ref("att_a"),
        ]);

        const saved = answered(first.model, yield* runSaves(first));

        const left = leaves[how](saved);
        const added = restore(left.model, "thread:a", [ref("att_b")]);

        const refusedAnswers = yield* runSaves(left).pipe(
          Effect.provideService(KeyValueStore.KeyValueStore, full)
        );

        const addedAnswers = yield* runSaves(added);

        const tab = answered(added.model, [...refusedAnswers, ...addedAnswers]);

        const told = update(tab, inA, Message.ChangedStoredAttachments());
        const later = answered(told.model, yield* runSaves(told));
        const stored = yield* storedSaved;

        expect({
          tray: readyIds(tab, "thread:a"),
          later: readyIds(later, "thread:a"),
          stored: stored["thread:a"]?.map(({ id }) => id) ?? [],
        }).toStrictEqual({
          tray: ["att_b"],
          later: ["att_b"],
          stored: ["att_b"],
        });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect.each(["after", "before"] as const)(
    "come back when a turn whose refused send took them out is put back, %s the refusal answered",
    (when) =>
      Effect.gen(function* () {
        const inA = { draftKey: Option.some("thread:a") };
        const store = yield* KeyValueStore.KeyValueStore;

        const full = KeyValueStore.make({
          ...store,
          set: (key) =>
            Effect.fail(
              new KeyValueStore.KeyValueStoreError({
                message: "quota exceeded",
                method: "set",
                key,
              })
            ),
        });

        const answered = (tab: Model, answers: ReadonlyArray<Message>) => {
          let model = tab;

          for (const answer of answers) {
            ({ model } = update(model, inA, answer));
          }

          return model;
        };

        const first = restore({ ...initial, loaded: true }, "thread:a", [
          ref("att_a"),
        ]);

        const saved = answered(first.model, yield* runSaves(first));

        const sent = clearSent(saved, "thread:a");

        const sentAnswers = yield* runSaves(sent).pipe(
          Effect.provideService(KeyValueStore.KeyValueStore, full)
        );

        const before =
          when === "before" ? sent.model : answered(sent.model, sentAnswers);

        const back = restore(before, "thread:a", [ref("att_a")]);

        const backAnswers = yield* runSaves(back).pipe(
          Effect.provideService(KeyValueStore.KeyValueStore, full)
        );

        const tab = answered(
          back.model,
          when === "before" ? [...sentAnswers, ...backAnswers] : backAnswers
        );

        const told = update(tab, inA, Message.ChangedStoredAttachments());
        const later = answered(told.model, yield* runSaves(told));
        const stored = yield* storedSaved;

        expect({
          tray: readyIds(tab, "thread:a"),
          later: readyIds(later, "thread:a"),
          stored: stored["thread:a"]?.map(({ id }) => id) ?? [],
        }).toStrictEqual({
          tray: ["att_a"],
          later: ["att_a"],
          stored: ["att_a"],
        });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "stay gone once removed, when a refused add had a later save on its way that storage took",
    () =>
      Effect.gen(function* () {
        const inA = { draftKey: Option.some("thread:a") };
        const full = yield* refusingStore;

        const first = restore({ ...initial, loaded: true }, "thread:a", [
          ref("att_a"),
        ]);

        const saved = answeredIn(first.model, yield* runSaves(first), inA);

        const added = restore(saved, "thread:a", [ref("att_b")]);

        const removedA = update(
          added.model,
          inA,
          Message.ClickedRemove({ localId: localIdOf(added.model, "att_a") })
        );

        const addedAnswers = yield* runSaves(added).pipe(
          Effect.provideService(KeyValueStore.KeyValueStore, full)
        );

        const removedAnswers = yield* runSaves(removedA);

        const tab = answeredIn(
          removedA.model,
          [...addedAnswers, ...removedAnswers],
          inA
        );

        const removedB = update(
          tab,
          inA,
          Message.ClickedRemove({ localId: localIdOf(tab, "att_b") })
        );

        const later = answeredIn(
          removedB.model,
          yield* runSaves(removedB),
          inA
        );

        const stored = yield* storedSaved;

        expect({
          tray: readyIds(tab, "thread:a"),
          later: readyIds(later, "thread:a"),
          stored: stored["thread:a"]?.map(({ id }) => id) ?? [],
        }).toStrictEqual({ tray: ["att_b"], later: [], stored: [] });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );
});

describe("an upload answer", () => {
  it("is worth a new URL when the old one expired, is unknown or was used", () => {
    expect(isRetryableAnswer(400, Option.some("expired"))).toBeTruthy();
    expect(isRetryableAnswer(404, Option.none())).toBeTruthy();
    expect(isRetryableAnswer(409, Option.none())).toBeTruthy();
  });

  it("is final when the file itself was refused", () => {
    expect(isRetryableAnswer(400, Option.some("size_mismatch"))).toBeFalsy();
    expect(isRetryableAnswer(413, Option.some("too_large"))).toBeFalsy();
    expect(isRetryableAnswer(415, Option.some("unsupported_type"))).toBeFalsy();
  });
});
