import { IMAGE_FIT_LONG_EDGE } from "@cairn/protocol/Attachments";
import { Option } from "effect";

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

export type DownscalableImageMimeType = "image/png" | "image/jpeg";

export const downscalableImageMimeType = (
  mimeType: string
): Option.Option<DownscalableImageMimeType> => {
  const normalized = mimeType.toLowerCase();

  if (normalized === "image/png") {
    return Option.some("image/png");
  }

  return normalized === "image/jpeg" || normalized === "image/jpg"
    ? Option.some("image/jpeg")
    : Option.none();
};

export const fitImageAttachmentSize = (
  size: ImageSize,
  maxEdge = IMAGE_FIT_LONG_EDGE
): Option.Option<ImageSize> => {
  const longest = Math.max(size.width, size.height);

  if (longest <= maxEdge) {
    return Option.none();
  }

  const scale = maxEdge / longest;

  const fit = (edge: number) =>
    Math.max(1, Math.min(maxEdge, Math.round(edge * scale)));

  return Option.some({ width: fit(size.width), height: fit(size.height) });
};
