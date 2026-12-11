import { BrainId, ProjectId } from "@cairn/domain/Ids";
import { Effect, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { BrainAccess } from "../../queries/BrainAccess.ts";
import { BrainHttp } from "../../queries/BrainHttp.ts";
import { markImageLoad } from "../thread/TranscriptImage.ts";

export const PROJECT_FAVICON_SLOT = "project-favicon";

export const FAVICON_SHOWN_CLASS = "hidden data-[image-load=loaded]:block";

export const INITIAL_UNDER_FAVICON_CLASS =
  "group-data-[image-load=loaded]/bubble:invisible";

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

export const LoadProjectFavicon = Mount.makeStream(
  "LoadProjectFavicon",
  { args: FaviconArgs },
  (node: HTMLImageElement, _first, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const access = yield* BrainAccess;
        const http = yield* BrainHttp;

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

        const load = ({ brainId, projectId }: FaviconArgs) =>
          Effect.gen(function* () {
            yield* Effect.sync(() => {
              markImageLoad(node, "loading");
            });

            const target = yield* access.targetOf(brainId);
            const url = yield* http.faviconUrlOf(target, projectId);

            yield* Effect.sync(() => {
              node.src = url;
            });

            return "requested" satisfies FaviconLoad;
          }).pipe(
            Effect.catchTags({
              BrainUnavailable: () =>
                Effect.succeed("failed" satisfies FaviconLoad),
              BrainRequestFailed: () =>
                Effect.succeed("failed" satisfies FaviconLoad),
            }),
            Effect.tap((outcome) =>
              outcome === "failed"
                ? Effect.sync(() => {
                    node.removeAttribute("src");
                    markImageLoad(node, "failed");
                  })
                : Effect.void
            )
          );

        return changes.pipe(
          Stream.switchMap((args) => Stream.fromEffect(load(args)))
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
