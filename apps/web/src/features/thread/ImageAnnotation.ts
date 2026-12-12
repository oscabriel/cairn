import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Function, Option, Result, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { Command, Mount, UiSchema } from "effect/ui";
import { Canvas, Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";

import {
  ComposerInbox,
  threadComposerScope,
} from "../../domain/ComposerInbox.ts";
import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { BrainAccess } from "../../queries/BrainAccess.ts";
import { BrainHttp } from "../../queries/BrainHttp.ts";
import type { BrainTarget, ImageBytes } from "../../queries/BrainHttp.ts";

export const AnnotationTarget = UiSchema.TaggedEnum({
  Transcript: { entryId: Schema.Finite, index: Schema.Finite },
  Remote: { url: Schema.String },
});

export type AnnotationTarget = typeof AnnotationTarget.Type;

export const AnnotationColour = Schema.Literals([
  "red",
  "amber",
  "green",
  "blue",
  "white",
  "black",
]);

export type AnnotationColour = typeof AnnotationColour.Type;

export const ANNOTATION_COLOURS: Readonly<
  Record<AnnotationColour, { readonly hex: string; readonly name: string }>
> = {
  red: { hex: "#ef4444", name: "Red" },
  amber: { hex: "#f59e0b", name: "Amber" },
  green: { hex: "#22c55e", name: "Green" },
  blue: { hex: "#3b82f6", name: "Blue" },
  white: { hex: "#ffffff", name: "White" },
  black: { hex: "#000000", name: "Black" },
};

const OUTLINE_LIGHT = "rgba(255,255,255,0.85)";

const OUTLINE_DARK = "rgba(0,0,0,0.6)";

const outlineOf = (colour: AnnotationColour): string =>
  colour === "black" ? OUTLINE_LIGHT : OUTLINE_DARK;

export const AnnotationTool = Schema.Literals(["pen", "text"]);

export type AnnotationTool = typeof AnnotationTool.Type;

const Stroke = Schema.Struct({
  colour: AnnotationColour,
  width: Schema.Finite,
  points: Schema.Array(Canvas.Point),
});

type Stroke = typeof Stroke.Type;

export const Mark = UiSchema.TaggedEnum({
  Stroke: {
    colour: AnnotationColour,
    width: Schema.Finite,
    points: Schema.Array(Canvas.Point),
  },
  Label: {
    colour: AnnotationColour,
    size: Schema.Finite,
    x: Schema.Finite,
    y: Schema.Finite,
    text: Schema.String,
  },
});

export type Mark = typeof Mark.Type;

const LabelDraft = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  text: Schema.String,
});

type LabelDraft = typeof LabelDraft.Type;

export const AnnotationSource = Schema.Struct({
  url: Schema.String,
  width: Schema.Finite,
  height: Schema.Finite,
});

export type AnnotationSource = typeof AnnotationSource.Type;

export const ImageAnnotationProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  target: AnnotationTarget,
  name: Schema.String,
  canAddToChat: Schema.Boolean,
});

export type ImageAnnotationProps = typeof ImageAnnotationProps.Type;

export const ImageAnnotationModel = Schema.Struct({
  drawing: Schema.Boolean,
  tool: AnnotationTool,
  colour: AnnotationColour,
  marks: Schema.Array(Mark),
  stroke: Schema.Option(Stroke),
  label: Schema.Option(LabelDraft),
  source: Schema.Option(AnnotationSource),
  unreadable: Schema.Boolean,
  adding: Schema.Boolean,
  notice: Schema.Option(Schema.String),
});

export type ImageAnnotationModel = typeof ImageAnnotationModel.Type;

export const ImageAnnotationMessage = UiSchema.TaggedEnum({
  ClickedDraw: {},
  ClickedCancel: {},
  PickedTool: { tool: AnnotationTool },
  PickedColour: { colour: AnnotationColour },
  Pressed: { x: Schema.Finite, y: Schema.Finite },
  Moved: { x: Schema.Finite, y: Schema.Finite },
  Released: { x: Schema.Finite, y: Schema.Finite },
  TypedLabel: { text: Schema.String },
  CommittedLabel: {},
  ClickedUndo: {},
  LoadedSource: { source: AnnotationSource },
  FailedSource: {},
  ClickedAdd: {},
  Added: {},
  FailedAdd: { reason: Schema.String },
});

export type ImageAnnotationMessage = typeof ImageAnnotationMessage.Type;

export class ImageNotAdded extends Schema.TaggedError<ImageNotAdded>()(
  "ImageNotAdded",
  {
    reason: Schema.Literals(["unreadable", "elsewhere", "unpainted"]),
    message: Schema.String,
  }
) {}

const NOT_READ =
  "The image could not be read from the brain, so it was not added. Try again.";

const ELSEWHERE =
  "This image is not stored by the brain, so it cannot be added to the chat.";

const NOT_PAINTED =
  "This browser could not draw the annotated image, so it was not added. Add the original instead.";

const parseUrl = Option.liftThrowable((raw: string) => new URL(raw));

const DATA_IMAGE =
  /^data:(?<mimeType>image\/[\w.+-]+)(?:;[^,;]*)*?(?<base64>;base64)?,(?<payload>.*)$/su;

const dataImageOf = (url: string): Option.Option<ImageBytes> =>
  Option.flatMap(
    Option.fromNullishOr(DATA_IMAGE.exec(url)?.groups),
    (parts) => {
      const mimeType = parts.mimeType ?? "";
      const payload = parts.payload ?? "";
      const bytes =
        parts.base64 === undefined
          ? Option.map(
              Option.liftThrowable(decodeURIComponent)(payload),
              (text) => new TextEncoder().encode(text)
            )
          : Result.getSuccess(Base64.decode(payload));

      return Option.map(bytes, (decoded) => ({
        bytes: new Uint8Array(decoded),
        mimeType,
      }));
    }
  );

const brainPathOf = (brain: BrainTarget, url: string): Option.Option<string> =>
  Option.flatMap(parseUrl(brain.baseUrl), (base) => {
    const root = base.pathname.replace(/\/+$/u, "");

    return Option.flatMap(parseUrl(url), (asked) =>
      asked.origin === base.origin &&
      asked.username === "" &&
      asked.password === "" &&
      asked.pathname.startsWith(`${root}/`)
        ? Option.some(`${asked.pathname.slice(root.length)}${asked.search}`)
        : Option.none()
    );
  });

export const imageBytesWith = (
  access: BrainAccess["Service"],
  http: BrainHttp["Service"]
) =>
  Effect.fn("ImageAnnotation.imageBytes")(
    function* (brainId: BrainId, threadId: ThreadId, target: AnnotationTarget) {
      const brain = yield* access.targetOf(brainId);

      if (target._tag === "Transcript") {
        return yield* http.fetchTranscriptImage(brain, threadId, {
          entryId: target.entryId,
          index: target.index,
        });
      }

      const held = dataImageOf(target.url);

      if (Option.isSome(held)) {
        return held.value;
      }

      const path = brainPathOf(brain, target.url);

      if (Option.isNone(path)) {
        return yield* new ImageNotAdded({
          reason: "elsewhere",
          message: ELSEWHERE,
        });
      }

      return yield* http.fetchAsset(brain, path.value);
    },
    Effect.catchTags({
      BrainUnavailable: () =>
        Effect.fail(
          new ImageNotAdded({ reason: "unreadable", message: NOT_READ })
        ),
      BrainRequestFailed: () =>
        Effect.fail(
          new ImageNotAdded({ reason: "unreadable", message: NOT_READ })
        ),
    })
  );

const notPainted = () =>
  new ImageNotAdded({ reason: "unpainted", message: NOT_PAINTED });

const bitmapOf = (read: ImageBytes) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () =>
        await createImageBitmap(
          new Blob([read.bytes], { type: read.mimeType })
        ),
      catch: notPainted,
    }),
    (bitmap) =>
      Effect.sync(() => {
        bitmap.close();
      })
  );

const SOURCE_SHAPE = "annotation-source";

const FONT_FAMILY = "system-ui, sans-serif";

export const strokeWidthOf = (source: {
  readonly width: number;
  readonly height: number;
}): number =>
  Math.max(2, Math.round(Math.max(source.width, source.height) / 200));

export const labelSizeOf = (source: {
  readonly width: number;
  readonly height: number;
}): number =>
  Math.max(14, Math.round(Math.max(source.width, source.height) / 28));

const strokeShape = (stroke: Stroke): Canvas.Shape => {
  const [first, ...rest] = stroke.points;
  const start = first ?? { x: 0, y: 0 };
  const ends = rest.length === 0 ? [start] : rest;

  return Canvas.Path({
    commands: [
      Canvas.PathCommand.MoveTo({ x: start.x, y: start.y }),
      ...ends.map((point) =>
        Canvas.PathCommand.LineTo({ x: point.x, y: point.y })
      ),
    ],
    stroke: ANNOTATION_COLOURS[stroke.colour].hex,
    lineWidth: stroke.width,
    lineCap: "round",
    lineJoin: "round",
  });
};

const labelShapes = (
  label: Extract<Mark, { readonly _tag: "Label" }>
): ReadonlyArray<Canvas.Shape> => {
  const font = `600 ${String(label.size)}px ${FONT_FAMILY}`;

  return [
    Canvas.Text({
      x: label.x,
      y: label.y,
      content: label.text,
      font,
      baseline: "top",
      stroke: outlineOf(label.colour),
      lineWidth: label.size / 7,
    }),
    Canvas.Text({
      x: label.x,
      y: label.y,
      content: label.text,
      font,
      baseline: "top",
      fill: ANNOTATION_COLOURS[label.colour].hex,
    }),
  ];
};

export const annotationShapes = (
  marks: ReadonlyArray<Mark>
): ReadonlyArray<Canvas.Shape> =>
  marks.flatMap((mark) =>
    Mark.match(mark, {
      Stroke: (stroke) => [strokeShape(stroke)],
      Label: (label) => labelShapes(label),
    })
  );

interface Surface {
  readonly context:
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D;
  readonly encode: Effect.Effect<Blob, ImageNotAdded>;
}

const surfaceOf = (width: number, height: number): Option.Option<Surface> => {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);

    return Option.map(
      Option.fromNullishOr(canvas.getContext("2d")),
      (context) => ({
        context,
        encode: Effect.tryPromise({
          try: async () => await canvas.convertToBlob({ type: "image/png" }),
          catch: notPainted,
        }),
      })
    );
  }

  const canvas = globalThis.document.createElement("canvas");

  canvas.width = width;
  canvas.height = height;

  return Option.map(
    Option.fromNullishOr(canvas.getContext("2d")),
    (context) => ({
      context,
      encode: Effect.callback<Blob, ImageNotAdded>((resume) => {
        canvas.toBlob((blob) => {
          resume(
            blob === null ? Effect.fail(notPainted()) : Effect.succeed(blob)
          );
        }, "image/png");
      }),
    })
  );
};

const flattened = Effect.fnUntraced(function* (
  read: ImageBytes,
  marks: ReadonlyArray<Mark>
) {
  const bitmap = yield* bitmapOf(read);
  const surface = surfaceOf(bitmap.width, bitmap.height);

  if (Option.isNone(surface)) {
    return yield* notPainted();
  }

  Canvas.paint(
    surface.value.context,
    {
      width: bitmap.width,
      height: bitmap.height,
      shapes: [
        Canvas.Image({ src: SOURCE_SHAPE, x: 0, y: 0 }),
        ...annotationShapes(marks),
      ],
    },
    () => bitmap
  );

  return yield* surface.value.encode;
}, Effect.scoped);

const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const stemOf = (name: string): string => {
  const dot = name.lastIndexOf(".");

  return dot <= 0 ? name : name.slice(0, dot);
};

export const fileNameOf = (
  name: string,
  mimeType: string,
  annotated: boolean
): string => {
  const stem = stemOf(name.trim()) === "" ? "image" : stemOf(name.trim());

  if (annotated) {
    return `${stem}-annotated.png`;
  }

  return `${stem}.${IMAGE_EXTENSIONS[mimeType.split(";")[0]?.trim() ?? ""] ?? "png"}`;
};

export const AddImageArgs = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  target: AnnotationTarget,
  name: Schema.String,
  marks: Schema.Array(Mark),
});

export type AddImageArgs = typeof AddImageArgs.Type;

export const imageAdderWith = (
  access: BrainAccess["Service"],
  http: BrainHttp["Service"],
  inbox: ComposerInbox["Service"]
) => {
  const imageBytes = imageBytesWith(access, http);

  return Effect.fn("AddImageToChat")(function* ({
    brainId,
    marks,
    name,
    target,
    threadId,
  }: AddImageArgs) {
    const read = yield* imageBytes(brainId, threadId, target);
    const annotated = marks.length > 0;
    const blob = annotated
      ? yield* flattened(read, marks)
      : new Blob([read.bytes], { type: read.mimeType });

    yield* inbox.publish(threadComposerScope(threadId), {
      text: "",
      attachments: [],
      files: [
        new File([blob], fileNameOf(name, read.mimeType, annotated), {
          type: annotated ? "image/png" : read.mimeType,
        }),
      ],
      placement: "append",
    });
  });
};

export class AddImageToChat extends Command.Service<AddImageToChat>()(
  "cairn/web/AddImageToChat",
  { args: AddImageArgs.fields, error: ImageNotAdded }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      return imageAdderWith(
        yield* BrainAccess,
        yield* BrainHttp,
        yield* ComposerInbox
      );
    })
  );
}

export type SourceLoad =
  | { readonly _tag: "Loaded"; readonly source: AnnotationSource }
  | { readonly _tag: "Failed" };

const sizeOf = (read: ImageBytes) =>
  Effect.scoped(
    Effect.map(bitmapOf(read), (bitmap) => ({
      width: bitmap.width,
      height: bitmap.height,
    }))
  );

export const LoadAnnotationSource = Mount.makeStream(
  "LoadAnnotationSource",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      target: AnnotationTarget,
    },
  },
  (_node: HTMLElement, { brainId, target, threadId }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const imageBytes = imageBytesWith(yield* BrainAccess, yield* BrainHttp);
        const shown = yield* Effect.acquireRelease(
          Effect.sync((): { url: string } => ({ url: "" })),
          (held) =>
            Effect.sync(() => {
              if (held.url !== "") {
                URL.revokeObjectURL(held.url);
              }
            })
        );
        const loaded = yield* Effect.gen(function* () {
          const read = yield* imageBytes(brainId, threadId, target);
          const size = yield* sizeOf(read);

          shown.url = URL.createObjectURL(
            new Blob([read.bytes], { type: read.mimeType })
          );

          return {
            _tag: "Loaded",
            source: { url: shown.url, ...size },
          } satisfies SourceLoad;
        }).pipe(
          Effect.catchTag("ImageNotAdded", () =>
            Effect.succeed<SourceLoad>({ _tag: "Failed" })
          )
        );

        return Stream.succeed<SourceLoad>(loaded);
      })
    )
);

const freshDrawing = {
  marks: [],
  stroke: Option.none(),
  label: Option.none(),
} as const;

export const committedLabel = (
  model: ImageAnnotationModel
): ReadonlyArray<Mark> =>
  Option.match(model.label, {
    onNone: () => model.marks,
    onSome: (label) =>
      label.text.trim() === "" || Option.isNone(model.source)
        ? model.marks
        : [
            ...model.marks,
            Mark.Label({
              colour: model.colour,
              size: labelSizeOf(model.source.value),
              x: label.x,
              y: label.y,
              text: label.text.trim(),
            }),
          ],
  });

export const undone = (model: ImageAnnotationModel): ImageAnnotationModel =>
  Option.isSome(model.label)
    ? { ...model, label: Option.none() }
    : { ...model, marks: model.marks.slice(0, -1) };

const pressed = (
  model: ImageAnnotationModel,
  point: Canvas.Point
): ImageAnnotationModel => {
  if (model.adding || Option.isNone(model.source)) {
    return model;
  }

  if (model.tool === "text") {
    return {
      ...model,
      marks: committedLabel(model),
      label: Option.some({ x: point.x, y: point.y, text: "" }),
    };
  }

  return {
    ...model,
    marks: committedLabel(model),
    label: Option.none(),
    stroke: Option.some({
      colour: model.colour,
      width: strokeWidthOf(model.source.value),
      points: [point],
    }),
  };
};

const moved = (
  model: ImageAnnotationModel,
  point: Canvas.Point
): ImageAnnotationModel =>
  Option.match(model.stroke, {
    onNone: () => model,
    onSome: (stroke) => ({
      ...model,
      stroke: Option.some({ ...stroke, points: [...stroke.points, point] }),
    }),
  });

const released = (
  model: ImageAnnotationModel,
  point: Canvas.Point
): ImageAnnotationModel =>
  Option.match(model.stroke, {
    onNone: () => model,
    onSome: (stroke) => ({
      ...model,
      stroke: Option.none(),
      marks: [
        ...model.marks,
        Mark.Stroke({ ...stroke, points: [...stroke.points, point] }),
      ],
    }),
  });

const ImageAnnotationDef = Html.component({
  name: "ImageAnnotation",
  props: ImageAnnotationProps,
  model: ImageAnnotationModel,
  message: ImageAnnotationMessage,
});

const addCommand = (props: ImageAnnotationProps, marks: ReadonlyArray<Mark>) =>
  AddImageToChat.make({
    brainId: props.brainId,
    threadId: props.threadId,
    target: props.target,
    name: props.name,
    marks,
  }).pipe(
    Command.match({
      onSuccess: () => ImageAnnotationMessage.Added(),
      onFailure: (failure) =>
        ImageAnnotationMessage.FailedAdd({ reason: failure.message }),
    })
  );

export const ADDED_NOTICE = "Added to the chat.";

export const ImageAnnotationNoDeps = ImageAnnotationDef.make({
  init: () => ({
    drawing: false,
    tool: "pen",
    colour: "red",
    ...freshDrawing,
    source: Option.none(),
    unreadable: false,
    adding: false,
    notice: Option.none(),
  }),
  update: {
    ClickedDraw: ($) =>
      $.evolve({ drawing: true, notice: Option.none(), ...freshDrawing }),
    ClickedCancel: ($) =>
      $.model.adding ? $.model : $.evolve({ drawing: false, ...freshDrawing }),
    PickedTool: ($, { tool }) =>
      $.evolve({
        tool,
        marks: committedLabel($.model),
        label: Option.none(),
      }),
    PickedColour: ($, { colour }) => $.evolve({ colour }),
    Pressed: ($, { x, y }) => $.set(pressed($.model, { x, y })),
    Moved: ($, { x, y }) => $.set(moved($.model, { x, y })),
    Released: ($, { x, y }) => $.set(released($.model, { x, y })),
    TypedLabel: ($, { text }) =>
      $.evolve({
        label: Option.map($.model.label, (label) => ({ ...label, text })),
      }),
    CommittedLabel: ($) =>
      $.evolve({ marks: committedLabel($.model), label: Option.none() }),
    ClickedUndo: ($) => $.set(undone($.model)),
    LoadedSource: ($, { source }) =>
      $.evolve({ source: Option.some(source), unreadable: false }),
    FailedSource: ($) => $.evolve({ unreadable: true }),
    ClickedAdd: ($) => {
      if ($.model.adding || !$.props.canAddToChat) {
        return $.model;
      }

      const marks = $.model.drawing ? committedLabel($.model) : [];

      return $.evolve({
        marks,
        label: Option.none(),
        adding: true,
        notice: Option.none(),
      }).run(addCommand($.props, marks));
    },
    Added: ($) =>
      $.evolve({
        adding: false,
        drawing: false,
        ...freshDrawing,
        notice: Option.some(ADDED_NOTICE),
      }),
    FailedAdd: ($, { reason }) =>
      $.evolve({ adding: false, notice: Option.some(reason) }),
  },
  view: (h, model) =>
    h.div
      .attr("data-slot", "image-annotation")
      .class("contents")
      .children(
        actionRow(h, h.props, model),
        model.drawing && drawingDialog(h, h.props, model)
      ),
});

const ACTION_CLASS = classNames(
  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-(--radius-small) px-2 text-ink-2 hover:bg-select-2 hover:text-ink-1 disabled:cursor-not-allowed disabled:opacity-40 aria-pressed:bg-select-3 aria-pressed:text-ink-1",
  FOCUS_RING
);

const actionButton = (
  h: Html.H<ImageAnnotationMessage>,
  label: string,
  icon: IconName,
  message: ImageAnnotationMessage,
  options: {
    readonly text: string;
    readonly disabled: boolean;
    readonly pressed: Option.Option<boolean>;
  }
) =>
  h.button
    .attrs({
      type: "button",
      "aria-label": label,
      title: label,
      "aria-pressed": Option.getOrUndefined(
        Option.map(options.pressed, (value) => (value ? "true" : "false"))
      ),
    })
    .disabled(options.disabled)
    .class(ACTION_CLASS, TYPE.small)
    .on("click", message)
    .children(Icon(h, icon, "small"), h.span.children(options.text));

const noticeLine = (h: Html.H<ImageAnnotationMessage>, text: string) =>
  h.p
    .attrs({ role: "status", "data-slot": "annotation-notice" })
    .class("text-center text-ink-2", TYPE.small)
    .children(text);

const actionRow = (
  h: Html.H<ImageAnnotationMessage>,
  props: ImageAnnotationProps,
  model: ImageAnnotationModel
) =>
  h.div
    .attrs({ "data-slot": "annotation-actions" })
    .class("flex flex-col items-center gap-1 pb-2")
    .children(
      h.div
        .class(
          "glass-bar flex items-center gap-1 rounded-(--radius-medium) px-1 py-0.5"
        )
        .children(
          actionButton(
            h,
            "Draw on image",
            "Pencil",
            ImageAnnotationMessage.ClickedDraw(),
            {
              text: "Draw",
              disabled: model.adding,
              pressed: Option.some(model.drawing),
            }
          ),
          props.canAddToChat &&
            actionButton(
              h,
              "Add image to chat",
              "Paperclip",
              ImageAnnotationMessage.ClickedAdd(),
              {
                text: model.adding ? "Adding" : "Add to chat",
                disabled: model.adding,
                pressed: Option.none(),
              }
            )
        ),
      !model.drawing &&
        Option.isSome(model.notice) &&
        noticeLine(h, model.notice.value)
    );

const swatch = (
  h: Html.H<ImageAnnotationMessage>,
  model: ImageAnnotationModel,
  colour: AnnotationColour
) =>
  h.button
    .key(colour)
    .attrs({
      type: "button",
      role: "radio",
      "aria-checked": model.colour === colour ? "true" : "false",
      "aria-label": ANNOTATION_COLOURS[colour].name,
      title: ANNOTATION_COLOURS[colour].name,
    })
    .class(
      classNames(
        "flex size-7 cursor-pointer items-center justify-center rounded-(--radius-small) hover:bg-select-2 aria-checked:bg-select-3",
        FOCUS_RING
      )
    )
    .on("click", ImageAnnotationMessage.PickedColour({ colour }))
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("size-4 rounded-full ring-1 ring-stroke-2 ring-inset")
        .style({ background: ANNOTATION_COLOURS[colour].hex })
    );

const drawingToolbar = (
  h: Html.H<ImageAnnotationMessage>,
  props: ImageAnnotationProps,
  model: ImageAnnotationModel
) =>
  h.div
    .attrs({ role: "toolbar", "aria-label": "Drawing tools" })
    .class(
      "glass-bar m-3 flex max-w-[calc(100vw-1.5rem)] flex-wrap items-center justify-center gap-1 self-center rounded-(--radius-medium) px-2 py-1"
    )
    .children(
      actionButton(
        h,
        "Draw freehand",
        "Pencil",
        ImageAnnotationMessage.PickedTool({ tool: "pen" }),
        {
          text: "Pen",
          disabled: false,
          pressed: Option.some(model.tool === "pen"),
        }
      ),
      actionButton(
        h,
        "Add a text label",
        "PenLine",
        ImageAnnotationMessage.PickedTool({ tool: "text" }),
        {
          text: "Text",
          disabled: false,
          pressed: Option.some(model.tool === "text"),
        }
      ),
      h.div
        .attrs({ role: "radiogroup", "aria-label": "Colour" })
        .class("flex items-center")
        .children(
          AnnotationColour.literals.map((colour) => swatch(h, model, colour))
        ),
      actionButton(
        h,
        "Undo",
        "RotateCcw",
        ImageAnnotationMessage.ClickedUndo(),
        {
          text: "Undo",
          disabled:
            model.adding ||
            (model.marks.length === 0 && Option.isNone(model.label)),
          pressed: Option.none(),
        }
      ),
      actionButton(
        h,
        "Stop drawing",
        "X",
        ImageAnnotationMessage.ClickedCancel(),
        { text: "Cancel", disabled: model.adding, pressed: Option.none() }
      ),
      props.canAddToChat &&
        actionButton(
          h,
          "Add annotated image to chat",
          "Paperclip",
          ImageAnnotationMessage.ClickedAdd(),
          {
            text: model.adding ? "Adding" : "Add to chat",
            disabled: model.adding || Option.isNone(model.source),
            pressed: Option.none(),
          }
        )
    );

const pointOf = (payload: Html.PointerPayload) => ({
  x: Math.round(payload.x * 10) / 10,
  y: Math.round(payload.y * 10) / 10,
});

const labelField = (
  h: Html.H<ImageAnnotationMessage>,
  source: AnnotationSource,
  label: LabelDraft
) =>
  h.input
    .key(`label:${String(label.x)}:${String(label.y)}`)
    .attrs({
      type: "text",
      "aria-label": "Text label",
      placeholder: "Text label",
      autofocus: "",
      "data-slot": "annotation-label",
      value: label.text,
    })
    .class(
      "absolute z-(--layer-raised) w-48 max-w-[80%] rounded-(--radius-small) border border-stroke-2 bg-surface-overlay px-2 py-1 text-ink-1",
      TYPE.small
    )
    .style({
      left: `min(${String((label.x / source.width) * 100)}%, calc(100% - 12rem))`,
      top: `${String((label.y / source.height) * 100)}%`,
    })
    .on("input", ({ value }) =>
      ImageAnnotationMessage.TypedLabel({ text: value })
    )
    .on(
      "keydown",
      ({ composing, key }) =>
        key === "Enter" && !composing
          ? ImageAnnotationMessage.CommittedLabel()
          : undefined,
      { preventDefault: true }
    );

const canvasOf = (
  h: Html.H<ImageAnnotationMessage>,
  model: ImageAnnotationModel,
  source: AnnotationSource
) =>
  h.div
    .attr("data-slot", "annotation-surface")
    .class("relative m-auto inline-block shrink-0")
    .children(
      Canvas.view(h, {
        width: source.width,
        height: source.height,
        shapes: [
          Canvas.Image({
            src: source.url,
            x: 0,
            y: 0,
            width: source.width,
            height: source.height,
          }),
          ...annotationShapes([
            ...model.marks,
            ...Option.toArray(
              Option.map(model.stroke, (stroke) => Mark.Stroke(stroke))
            ),
          ]),
        ],
        onPointerDown: (payload) =>
          payload.button === 0
            ? ImageAnnotationMessage.Pressed(pointOf(payload))
            : undefined,
        onPointerMove: (payload) =>
          Option.isSome(model.stroke)
            ? ImageAnnotationMessage.Moved(pointOf(payload))
            : undefined,
        onPointerUp: (payload) =>
          Option.isSome(model.stroke)
            ? ImageAnnotationMessage.Released(pointOf(payload))
            : undefined,
      })
        .attrs({
          role: "img",
          "aria-label": "Drawing surface",
          "data-tool": model.tool,
        })
        .class(
          "block h-auto max-h-[calc(100dvh-9rem)] w-auto max-w-[calc(100vw-2rem)] touch-none rounded-(--radius-medium)",
          model.tool === "text" ? "cursor-text" : "cursor-crosshair"
        ),
      Option.match(model.label, {
        onNone: () => null,
        onSome: (label) => labelField(h, source, label),
      })
    );

const stageOf = (
  h: Html.H<ImageAnnotationMessage>,
  props: ImageAnnotationProps,
  model: ImageAnnotationModel
) =>
  h.div
    .attr("data-slot", "annotation-stage")
    .class("flex min-h-0 flex-1 overflow-auto p-4")
    .onMount(
      LoadAnnotationSource({
        brainId: props.brainId,
        threadId: props.threadId,
        target: props.target,
      }).pipe(
        Mount.map((load) =>
          load._tag === "Loaded"
            ? ImageAnnotationMessage.LoadedSource({ source: load.source })
            : ImageAnnotationMessage.FailedSource()
        )
      )
    )
    .children(
      Option.match(model.source, {
        onNone: () =>
          h.p
            .attr("role", model.unreadable ? "alert" : "status")
            .class(
              "m-auto",
              model.unreadable ? "text-tone-failed" : "text-ink-3",
              TYPE.small
            )
            .children(
              model.unreadable
                ? "This image could not be read, so it cannot be drawn on."
                : "Opening the image"
            ),
        onSome: (source) => canvasOf(h, model, source),
      })
    );

const drawingDialog = (
  h: Html.H<ImageAnnotationMessage>,
  props: ImageAnnotationProps,
  model: ImageAnnotationModel
) =>
  Dialog(h, {
    key: "image-annotation",
    props: { open: true, modal: true },
    onEmit: {
      RequestedOpen: Function.constUndefined,
      RequestedClose: () => ImageAnnotationMessage.ClickedCancel(),
      Settled: Function.constUndefined,
    },
    view: (dialog) => {
      const portal = dialog.portal(h.div);

      if (portal === undefined) {
        return h.div.class("contents");
      }

      return portal.attr("data-slot", "image-annotation-portal").children(
        dialog
          .backdrop(h.div)
          ?.class(
            "fixed inset-0 z-(--layer-popover) bg-scrim backdrop-blur-sm"
          ),
        dialog
          .popup(h.div)
          .attrs({
            "data-slot": "image-annotation-editor",
            "aria-label": "Draw on image",
          })
          .class("fixed inset-0 z-(--layer-popover) flex flex-col outline-none")
          .children(
            dialog.title(h.h2).class("sr-only").children("Draw on image"),
            drawingToolbar(h, props, model),
            stageOf(h, props, model),
            Option.isSome(model.notice) &&
              h.p
                .attrs({ role: "alert", "data-slot": "annotation-notice" })
                .class("pb-4 text-center text-tone-failed", TYPE.small)
                .children(model.notice.value)
          )
      );
    },
  });

export const imageAnnotation = <Msg>(
  h: Html.H<Msg>,
  props: ImageAnnotationProps,
  key: string
) => ImageAnnotationNoDeps(h, { key, props });
