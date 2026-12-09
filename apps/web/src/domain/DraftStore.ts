import { MAX_ATTACHMENTS_PER_MESSAGE } from "@cairn/domain/AttachmentLimits";
import { AttachmentRef } from "@cairn/domain/Types";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

import { ClientStorage } from "./ClientStorage.ts";

export const DRAFT_KEY_PREFIX = "cairn:draft:";

export const draftKeyOf = (scope: string): string =>
  `${DRAFT_KEY_PREFIX}${scope}`;

export const Draft = Schema.Struct({
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
});

export type Draft = typeof Draft.Type;

export const EMPTY_DRAFT: Draft = { text: "", attachments: [] };

const StoredDraft = Schema.Struct({
  v: Schema.Literal(2),
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
});

const StoredDraftJson = Schema.fromJsonString(StoredDraft);

const decodeStored = Schema.decodeOption(StoredDraftJson);

const encodeStored = Schema.encodeSync(StoredDraftJson);

export const isEmptyDraft = (draft: Draft): boolean =>
  draft.text.trim() === "" && draft.attachments.length === 0;

export const parseStoredDraft = (raw: string): Option.Option<Draft> => {
  const draft = Option.getOrElse(
    Option.map(decodeStored(raw), (stored) => ({
      text: stored.text,
      attachments: stored.attachments,
    })),
    () => ({ text: raw, attachments: [] })
  );

  return isEmptyDraft(draft) ? Option.none() : Option.some(draft);
};

export const storedDraftOf = (draft: Draft): string =>
  encodeStored({ v: 2, text: draft.text, attachments: draft.attachments });

export const joinedDraft = (held: Draft, added: Draft): Draft => {
  const known = new Set(held.attachments.map((ref) => ref.id));

  return {
    text: [held.text.trim(), added.text.trim()]
      .filter((text) => text !== "")
      .join("\n\n"),
    attachments: [
      ...held.attachments,
      ...added.attachments.filter((ref) => !known.has(ref.id)),
    ].slice(0, MAX_ATTACHMENTS_PER_MESSAGE),
  };
};

export class DraftStore extends Context.Service<
  DraftStore,
  {
    load(scope: string): Effect.Effect<Option.Option<Draft>>;
    save(scope: string, draft: Draft): Effect.Effect<void>;
    carry(from: string, to: string, draft: Draft): Effect.Effect<void>;
  }
>()("cairn/web/domain/DraftStore") {
  static readonly layerNoDeps = Layer.effect(
    DraftStore,
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      const load = (scope: string) =>
        store.get(draftKeyOf(scope)).pipe(
          Effect.map((raw) =>
            Option.flatMap(Option.fromUndefinedOr(raw), parseStoredDraft)
          ),
          Effect.orElseSucceed(() => Option.none<Draft>())
        );

      const save = (scope: string, draft: Draft) =>
        (isEmptyDraft(draft)
          ? store.remove(draftKeyOf(scope))
          : store.set(draftKeyOf(scope), storedDraftOf(draft))
        ).pipe(Effect.orElseSucceed(() => {}));

      const carry = Effect.fn("DraftStore.carry")(function* (
        from: string,
        to: string,
        draft: Draft
      ) {
        const held = yield* load(to);

        yield* save(
          to,
          Option.match(held, {
            onNone: () => draft,
            onSome: (waiting) => joinedDraft(waiting, draft),
          })
        );
        yield* save(from, EMPTY_DRAFT);
      });

      return DraftStore.of({ load, save, carry });
    })
  );

  static readonly layer = DraftStore.layerNoDeps.pipe(
    Layer.provide(ClientStorage)
  );

  static readonly layerTest = DraftStore.layerNoDeps.pipe(
    Layer.provide(KeyValueStore.layerMemory)
  );
}
