import { BrainId, ProjectId } from "@cairn/domain/Ids";
import { Effect, Option, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ProjectFavicons } from "../../queries/ProjectFavicons.ts";
import { markImageLoad } from "../thread/TranscriptImage.ts";

export const PROJECT_FAVICON_SLOT = "project-favicon";

export const FAVICON_SHOWN_CLASS = "hidden data-[image-load=loaded]:block";

export const INITIAL_UNDER_FAVICON_CLASS =
  "group-data-[image-load=loaded]/bubble:invisible";

export const FAVICON_SELECTED_RING =
  "data-[image-load=loaded]:ring-2 data-[image-load=loaded]:ring-accent-fill data-[image-load=loaded]:ring-offset-2 data-[image-load=loaded]:ring-offset-surface-rail";

export const FAVICON_HOVER_RING =
  "data-[image-load=loaded]:hover:ring-2 data-[image-load=loaded]:hover:ring-stroke-2 data-[image-load=loaded]:hover:ring-offset-2 data-[image-load=loaded]:hover:ring-offset-surface-rail";

const FaviconArgs = Schema.Struct({
  brainId: BrainId,
  projectId: ProjectId,
});

type FaviconArgs = typeof FaviconArgs.Type;

export type FaviconLoad = "requested" | "failed";

export interface RailFaviconPlace {
  readonly brainId: BrainId;
  readonly placement: "desktop" | "drawer";
}

export const showProjectFavicon = Effect.fn("RailFavicon.showProjectFavicon")(
  function* (node: HTMLImageElement, args: FaviconArgs) {
    const favicons = yield* ProjectFavicons;

    yield* Effect.sync(() => {
      markImageLoad(node, "loading");
    });

    const url = yield* favicons.urlOf(args);

    return yield* Effect.sync((): FaviconLoad => {
      if (Option.isNone(url)) {
        node.removeAttribute("src");
        markImageLoad(node, "failed");

        return "failed";
      }

      node.src = url.value;

      return "requested";
    });
  }
);

export const watchFaviconLoad = Effect.fn("RailFavicon.watchFaviconLoad")(
  function* (node: HTMLImageElement) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const loaded = () => {
          markImageLoad(node, "loaded");
        };
        const failed = () => {
          markImageLoad(node, "failed");
        };

        node.addEventListener("load", loaded);
        node.addEventListener("error", failed);

        return { loaded, failed };
      }),
      ({ loaded, failed }) =>
        Effect.sync(() => {
          node.removeEventListener("load", loaded);
          node.removeEventListener("error", failed);
        })
    );
  }
);

export const LoadProjectFavicon = Mount.makeStream(
  "LoadProjectFavicon",
  { args: FaviconArgs },
  (node: HTMLImageElement, _first, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* watchFaviconLoad(node);

        return changes.pipe(
          Stream.switchMap((args) =>
            Stream.fromEffect(showProjectFavicon(node, args))
          )
        );
      })
    )
);

const RailFaviconMessage = UiSchema.TaggedEnum({ Requested: {} });

const RailFaviconDef = Html.component({
  name: "RailFavicon",
  props: FaviconArgs,
  model: Schema.Struct({}),
  message: RailFaviconMessage,
});

export const RailFaviconNoDeps = RailFaviconDef.make({
  init: () => ({}),
  update: { Requested: ($) => $.model },
  view: (h) =>
    h.img
      .attrs({
        "data-slot": PROJECT_FAVICON_SLOT,
        alt: "",
        decoding: "async",
        draggable: "false",
      })
      .class(
        "absolute inset-0 size-full rounded-[9px] bg-surface-rail object-contain",
        FAVICON_SHOWN_CLASS
      )
      .onMount(
        LoadProjectFavicon({
          brainId: h.props.brainId,
          projectId: h.props.projectId,
        }).pipe(Mount.map(() => RailFaviconMessage.Requested()))
      ),
});
