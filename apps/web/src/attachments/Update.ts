import {
  admitAttachmentFiles,
  imageTooLarge,
} from "@cairn/client-logic/AttachmentFiles";
import { nextPastedTextFileName } from "@cairn/client-logic/TextPaste";
import type { AttachmentRef } from "@cairn/protocol/Attachments";
import type { AttachmentId } from "@cairn/protocol/Ids";
import { Array, Option, Record } from "effect";
import { Command, UiStruct } from "effect/ui";

import { laterRead } from "../storage/TabChanges.ts";
import type { LastRead } from "../storage/TabChanges.ts";
import {
  DiscardAttachment,
  LoadSaved,
  PrepareImage,
  RevokePreview,
  SaveReady,
  UploadAttachment,
} from "./Command.ts";
import type { AttachmentsCommands } from "./Command.ts";
import { Events, Message } from "./Message.ts";
import { AttachmentStatus, initial } from "./Model.ts";
import type { AttachmentsContext, Item, Model, SendIntent } from "./Model.ts";
import { rebaseSaved, savedUnion, savedWithin, savedWithout } from "./Saved.ts";
import type { SavedAttachments } from "./Saved.ts";
import { MAX_CONCURRENT_UPLOADS } from "./UploadQueue.ts";

type TrayCommand = Command.Command<Message, AttachmentsCommands>;

export interface UpdateReturn {
  readonly model: Model;
  readonly commands: ReadonlyArray<TrayCommand>;
  readonly events: ReadonlyArray<Events>;
}

const stay = (model: Model): UpdateReturn => ({
  model,
  commands: [],
  events: [],
});

const MAX_AUTOMATIC_ATTEMPTS = 2;

export const init = (): UpdateReturn => ({
  model: initial,
  commands: [LoadSaved.make()],
  events: [],
});

export const itemsOf = (model: Model, draftKey: string): ReadonlyArray<Item> =>
  Array.filter(model.items, (item) => item.draftKey === draftKey);

const isPending = (item: Item): boolean =>
  AttachmentStatus.match(item.status, {
    Preparing: () => true,
    Queued: () => true,
    Uploading: () => true,
    Ready: () => false,
    Failed: () => false,
  });

const isFailed = (item: Item): boolean =>
  AttachmentStatus.is("Failed")(item.status);

export const readyRef = (item: Item): Option.Option<AttachmentRef> =>
  AttachmentStatus.is("Ready")(item.status)
    ? Option.some(item.status.ref)
    : Option.none();

export const pendingCount = (model: Model, draftKey: string): number =>
  Array.filter(itemsOf(model, draftKey), isPending).length;

export const mustWait = (model: Model, draftKey: string): boolean =>
  Array.some(
    itemsOf(model, draftKey),
    (item) => isPending(item) || isFailed(item)
  );

export const readyIds = (
  model: Model,
  draftKey: string
): ReadonlyArray<AttachmentId> =>
  Array.getSomes(itemsOf(model, draftKey).map(readyRef)).map(({ id }) => id);

export const waitsFor = (model: Model, draftKey: string): boolean =>
  Record.has(model.waitingSends, draftKey);

export const noticeFor = (
  model: Model,
  draftKey: string
): Option.Option<string> => Record.get(model.notices, draftKey);

const setNotice = (
  model: Model,
  draftKey: string,
  text: Option.Option<string>
): Model =>
  UiStruct.evolve(model, {
    notices: (notices) =>
      Option.match(text, {
        onNone: () => Record.remove(notices, draftKey),
        onSome: (note) => Record.set(notices, draftKey, note),
      }),
  });

export const hasAttachments = (model: Model, draftKey: string): boolean =>
  Array.some(model.items, (item) => item.draftKey === draftKey);

const savedFrom = (items: ReadonlyArray<Item>): SavedAttachments =>
  Array.reduce(
    items,
    Record.empty<string, ReadonlyArray<AttachmentRef>>(),
    (saved, item) =>
      Option.match(readyRef(item), {
        onNone: () => saved,
        onSome: (ref) => ({
          ...saved,
          [item.draftKey]: Array.append(saved[item.draftKey] ?? [], ref),
        }),
      })
  );

interface Saving {
  readonly model: Model;
  readonly commands: ReadonlyArray<TrayCommand>;
}

const save = (model: Model): Saving => {
  if (!model.loaded) {
    return { model, commands: [] };
  }

  const drafts = savedFrom(model.items);

  return {
    model: UiStruct.evolve(model, { stored: drafts }),
    commands: [
      SaveReady.make({ base: model.stored, read: model.storedRead, drafts }),
    ],
  };
};

const revokeCommands = (
  items: ReadonlyArray<Item>
): ReadonlyArray<TrayCommand> =>
  Array.getSomes(items.map((item) => item.previewUrl)).map((url) =>
    RevokePreview.make({ url })
  );

const replaceItem = (
  model: Model,
  localId: string,
  change: (item: Item) => Item
): Model =>
  UiStruct.evolve(model, {
    items: (items) =>
      items.map((item) => (item.localId === localId ? change(item) : item)),
  });

const findItem = (model: Model, localId: string): Option.Option<Item> =>
  Array.findFirst(model.items, (item) => item.localId === localId);

const pump = (model: Model) => {
  let running = Array.filter(model.items, (item) =>
    AttachmentStatus.is("Uploading")(item.status)
  ).length;

  const commands: Array<TrayCommand> = [];

  const items = model.items.map((item) => {
    if (
      running >= MAX_CONCURRENT_UPLOADS ||
      !AttachmentStatus.is("Queued")(item.status)
    ) {
      return item;
    }

    return Option.match(item.file, {
      onNone: () => item,
      onSome: (file) => {
        running += 1;
        commands.push(
          UploadAttachment.make({
            localId: item.localId,
            file,
            name: item.name,
            mimeType: item.mimeType,
            pastedAt: item.pastedAt,
          })
        );

        return {
          ...item,
          attempts: item.attempts + 1,
          status: AttachmentStatus.Uploading({ progress: 0 }),
        };
      },
    });
  });

  return { model: UiStruct.evolve(model, { items }), commands };
};

const stopWaiting = (model: Model, draftKey: string): Model =>
  UiStruct.evolve(model, {
    waitingSends: (waiting) => Record.remove(waiting, draftKey),
  });

const settleWaitingSend = (model: Model): UpdateReturn =>
  Array.reduce(
    Record.toEntries(model.waitingSends),
    stay(model),
    (settled: UpdateReturn, [draftKey, intent]): UpdateReturn => {
      const items = itemsOf(settled.model, draftKey);

      if (Array.some(items, isPending)) {
        return settled;
      }

      if (Array.some(items, isFailed)) {
        return {
          ...settled,
          model: setNotice(
            stopWaiting(settled.model, draftKey),
            draftKey,
            Option.some(
              "An attachment did not upload, so the message was not sent. Retry or remove it, then send again."
            )
          ),
        };
      }

      return settled.events.length === 0
        ? {
            model: stopWaiting(settled.model, draftKey),
            commands: [],
            events: [Events.ReadyToSend({ draftKey, intent })],
          }
        : settled;
    }
  );

const afterChange = (
  model: Model,
  commands: ReadonlyArray<TrayCommand>,
  event: Option.Option<Events> = Option.none()
): UpdateReturn => {
  const pumped = pump(model);
  const settled = settleWaitingSend(pumped.model);

  return {
    model: settled.model,
    commands: [...commands, ...pumped.commands],
    events:
      settled.events.length === 0 ? Option.toArray(event) : settled.events,
  };
};

const fileFacts = (file: File) => ({
  name: file.name,
  type: file.type,
  size: file.size,
});

const addFiles = (
  model: Model,
  context: AttachmentsContext,
  files: ReadonlyArray<File>,
  pastedAt: Option.Option<number>,
  rename: (item: Item, siblings: ReadonlyArray<Item>) => string = (item) =>
    item.name
): UpdateReturn => {
  if (Option.isNone(context.draftKey) || files.length === 0) {
    return stay(model);
  }

  const draftKey = context.draftKey.value;
  const existing = itemsOf(model, draftKey);
  const admission = admitAttachmentFiles(files.map(fileFacts), existing.length);
  const commands: Array<TrayCommand> = [];
  const added: Array<Item> = [];

  for (const [offset, admitted] of admission.admitted.entries()) {
    const file = files[admitted.index];

    if (file !== undefined) {
      const localId = `attachment-${model.nextLocalId + offset}`;
      const isImage = admitted.kind === "image";

      const draft: Item = {
        localId,
        draftKey,
        name: file.name,
        mimeType: admitted.mimeType,
        sizeBytes: file.size,
        isImage,
        file: Option.some(file),
        previewUrl: Option.none(),
        pastedAt,
        pasteToRequestMs: Option.none(),
        attempts: 0,
        status: isImage
          ? AttachmentStatus.Preparing()
          : AttachmentStatus.Queued(),
      };

      added.push({ ...draft, name: rename(draft, [...existing, ...added]) });

      if (isImage) {
        commands.push(
          PrepareImage.make({ localId, file, mimeType: admitted.mimeType })
        );
      }
    }
  }

  const next = setNotice(
    UiStruct.evolve(model, {
      items: (items) => [...items, ...added],
      nextLocalId: (id) => id + admission.admitted.length,
    }),
    draftKey,
    admission.refusals.length === 0
      ? Option.none()
      : Option.some(admission.refusals.join(" "))
  );

  return afterChange(next, commands);
};

const pastedTextName = (_item: Item, siblings: ReadonlyArray<Item>): string =>
  nextPastedTextFileName(siblings.map(({ name }) => name));

const removeItem = (model: Model, localId: string): UpdateReturn =>
  Option.match(findItem(model, localId), {
    onNone: () => stay(model),
    onSome: (item) => {
      const without = UiStruct.evolve(model, {
        items: (items) =>
          Array.filter(items, (other) => other.localId !== localId),
      });

      const cancel: ReadonlyArray<TrayCommand> = AttachmentStatus.is(
        "Uploading"
      )(item.status)
        ? [Command.interrupt(UploadAttachment, { localId })]
        : [];

      const ref = readyRef(item);

      const discard: ReadonlyArray<TrayCommand> = Option.match(ref, {
        onNone: () => [],
        onSome: ({ id }) => [DiscardAttachment.make({ attachmentId: id })],
      });

      const saved: Saving = Option.match(ref, {
        onNone: () => ({ model: without, commands: [] }),
        onSome: () => save(without),
      });

      return afterChange(
        saved.model,
        Array.appendAll(
          [...cancel, ...revokeCommands([item]), ...discard],
          saved.commands
        ),
        Option.map(ref, ({ id }) =>
          Events.Detached({ draftKey: item.draftKey, attachmentId: id })
        )
      );
    },
  });

const requeue = (item: Item): Item =>
  AttachmentStatus.is("Failed")(item.status) &&
  item.status.retryable &&
  Option.isSome(item.file)
    ? { ...item, attempts: 0, status: AttachmentStatus.Queued() }
    : item;

const readyItemsFor = (
  model: Model,
  draftKey: string,
  refs: ReadonlyArray<AttachmentRef>
) => {
  const known = new Set(
    Array.getSomes(model.items.map(readyRef)).map(({ id }) => id)
  );

  let next = model.nextLocalId;

  const items = Array.filter(refs, ({ id }) => !known.has(id)).map(
    (ref): Item => {
      const localId = `attachment-${next}`;

      next += 1;

      return {
        localId,
        draftKey,
        name: ref.name,
        mimeType: ref.mimeType,
        sizeBytes: ref.sizeBytes,
        isImage: ref.kind === "image",
        file: Option.none(),
        previewUrl: Option.none(),
        pastedAt: Option.none(),
        pasteToRequestMs: Option.none(),
        attempts: 0,
        status: AttachmentStatus.Ready({ ref }),
      };
    }
  );

  return { items, nextLocalId: next };
};

const restoreSaved = (model: Model, saved: SavedAttachments): Model => {
  let { nextLocalId } = model;
  const restored: Array<Item> = [];

  for (const [draftKey, refs] of Record.toEntries(saved)) {
    const made = readyItemsFor({ ...model, nextLocalId }, draftKey, refs);

    restored.push(...made.items);
    ({ nextLocalId } = made);
  }

  return UiStruct.evolve(model, {
    items: (items) => [...restored, ...items],
    nextLocalId,
    loaded: true,
  });
};

const isIn = (saved: SavedAttachments, item: Item, ref: AttachmentRef) =>
  Option.exists(Record.get(saved, item.draftKey), (refs) =>
    refs.some(({ id }) => id === ref.id)
  );

const syncSaved = (
  model: Model,
  written: SavedAttachments,
  stored: SavedAttachments,
  read: Option.Option<LastRead>
) => {
  const mine = savedFrom(model.items);
  const refused = savedWithout(model.refusedRemovals, mine);
  const target = savedWithout(rebaseSaved(written, mine, stored), refused);

  const isGone = (item: Item): boolean =>
    Option.exists(readyRef(item), (ref) => !isIn(target, item, ref));

  const dropped = Array.filter(model.items, isGone);
  const kept = Array.filter(model.items, (item) => !isGone(item));

  const next = UiStruct.evolve(
    restoreSaved(UiStruct.evolve(model, { items: kept }), target),
    {
      stored: savedUnion(
        rebaseSaved(written, model.stored, stored),
        savedWithin(mine, stored)
      ),
      storedRead: (last) => laterRead(read, last),
      refusedRemovals: savedWithin(refused, stored),
    }
  );

  return { model: next, commands: revokeCommands(dropped), events: [] };
};

export const requestSend = (
  model: Model,
  draftKey: string,
  intent: SendIntent
): UpdateReturn =>
  afterChange(
    setNotice(
      UiStruct.evolve(model, {
        items: (items) =>
          items.map((item) =>
            item.draftKey === draftKey ? requeue(item) : item
          ),
        waitingSends: (waiting) => Record.set(waiting, draftKey, intent),
      }),
      draftKey,
      Option.none()
    ),
    []
  );

export const readyRefs = (
  model: Model,
  draftKey: string
): ReadonlyArray<AttachmentRef> =>
  Array.getSomes(itemsOf(model, draftKey).map(readyRef));

export const restore = (
  model: Model,
  draftKey: string,
  refs: ReadonlyArray<AttachmentRef>
): UpdateReturn => {
  const made = readyItemsFor(model, draftKey, refs);

  const saved = save(
    UiStruct.evolve(model, {
      items: (items) => [...items, ...made.items],
      nextLocalId: made.nextLocalId,
    })
  );

  return { ...saved, events: [] };
};

export const noteNotSent = (model: Model, draftKey: string): Model =>
  setNotice(
    model,
    draftKey,
    Option.some(
      "Not sent: its attachments finished after you moved away. Press Send again."
    )
  );

export const clearSent = (model: Model, draftKey: string): UpdateReturn => {
  const sent = itemsOf(model, draftKey);

  const saved = save(
    setNotice(
      stopWaiting(
        UiStruct.evolve(model, {
          items: (items) =>
            Array.filter(items, (item) => item.draftKey !== draftKey),
        }),
        draftKey
      ),
      draftKey,
      Option.none()
    )
  );

  return {
    model: saved.model,
    commands: Array.appendAll(revokeCommands(sent), saved.commands),
    events: [],
  };
};

export const update = (
  model: Model,
  context: AttachmentsContext,
  message: Message
): UpdateReturn =>
  Message.match(message, {
    PastedFiles: ({ files, pastedAt }) =>
      addFiles(model, context, files, Option.some(pastedAt)),
    PastedText: ({ file, pastedAt }) =>
      addFiles(model, context, [file], Option.some(pastedAt), pastedTextName),
    DroppedFiles: ({ files }) => addFiles(model, context, files, Option.none()),
    PickedFiles: ({ files }) => addFiles(model, context, files, Option.none()),
    ClickedRemove: ({ localId }) => removeItem(model, localId),
    ClickedRetry: ({ localId }) =>
      afterChange(replaceItem(model, localId, requeue), []),
    ClickedDismissNotice: () =>
      Option.match(context.draftKey, {
        onNone: () => stay(model),
        onSome: (draftKey) => stay(setNotice(model, draftKey, Option.none())),
      }),

    PreparedImage: ({ file, localId, previewUrl }) =>
      Option.match(findItem(model, localId), {
        onNone: () => ({
          model,
          commands: Option.match(previewUrl, {
            onNone: () => [],
            onSome: (url) => [RevokePreview.make({ url })],
          }),
          events: [],
        }),
        onSome: () =>
          afterChange(
            replaceItem(model, localId, (item) => ({
              ...item,
              name: file.name,
              mimeType: file.type || item.mimeType,
              sizeBytes: file.size,
              file: Option.some(file),
              previewUrl,
              status: Option.match(imageTooLarge(file.size), {
                onNone: () => AttachmentStatus.Queued(),
                onSome: (reason) =>
                  AttachmentStatus.Failed({ reason, retryable: false }),
              }),
            })),
            []
          ),
      }),
    ProgressedUpload: ({ localId, progress }) =>
      stay(
        replaceItem(model, localId, (item) =>
          AttachmentStatus.is("Uploading")(item.status) &&
          progress > item.status.progress
            ? { ...item, status: AttachmentStatus.Uploading({ progress }) }
            : item
        )
      ),
    SucceededUpload: ({ localId, pasteToRequestMs, ref }) =>
      Option.match(findItem(model, localId), {
        onNone: () => ({
          model,
          commands: [DiscardAttachment.make({ attachmentId: ref.id })],
          events: [],
        }),
        onSome: (item) => {
          const next = replaceItem(model, localId, (current) => ({
            ...current,
            file: Option.none(),
            pasteToRequestMs,
            status: AttachmentStatus.Ready({ ref }),
          }));

          const saved = save(next);

          return afterChange(
            saved.model,
            saved.commands,
            Option.some(
              Events.Attached({
                draftKey: item.draftKey,
                attachmentId: ref.id,
              })
            )
          );
        },
      }),
    FailedUpload: ({ localId, pasteToRequestMs, reason, retryable }) =>
      afterChange(
        replaceItem(model, localId, (item) => {
          const measured = Option.orElse(
            item.pasteToRequestMs,
            () => pasteToRequestMs
          );

          return retryable && item.attempts < MAX_AUTOMATIC_ATTEMPTS
            ? {
                ...item,
                pasteToRequestMs: measured,
                status: AttachmentStatus.Queued(),
              }
            : {
                ...item,
                pasteToRequestMs: measured,
                status: AttachmentStatus.Failed({ reason, retryable }),
              };
        }),
        []
      ),
    CompletedDiscard: () => stay(model),
    CompletedRevokePreview: () => stay(model),

    LoadedSaved: ({ drafts, read }) => {
      const restored = syncSaved(model, model.stored, drafts, read);
      const saved = save(restored.model);

      return {
        model: saved.model,
        commands: Array.appendAll(restored.commands, saved.commands),
        events: [],
      };
    },
    ChangedStoredAttachments: () => ({ ...save(model), events: [] }),
    CompletedSave: ({ base, read, stored, written }) =>
      Option.match(stored, {
        onSome: (saved) => syncSaved(model, written, saved, read),
        onNone: () => {
          const unsaved = UiStruct.evolve(model, {
            stored: rebaseSaved(written, model.stored, base),
            refusedRemovals: (refused) =>
              savedUnion(refused, savedWithout(base, written)),
          });

          return Option.match(context.draftKey, {
            onNone: () => stay(unsaved),
            onSome: (draftKey) =>
              stay(
                setNotice(
                  unsaved,
                  draftKey,
                  Option.some(
                    "Attachments could not be saved on this device. Send before you reload this page."
                  )
                )
              ),
          });
        },
      }),

    RequestedSend: ({ draftKey, intent }) =>
      requestSend(model, draftKey, intent),
    RestoredAttachments: ({ draftKey, refs }) => restore(model, draftKey, refs),
    LetGoSend: ({ draftKey }) => stay(noteNotSent(model, draftKey)),
    SentDraft: ({ draftKey }) => clearSent(model, draftKey),
  });
