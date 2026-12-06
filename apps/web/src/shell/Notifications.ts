import { Option } from "effect";

const BADGE_ATTRIBUTE = "data-cairn-badge";

const badgeImage = (count: number): Option.Option<string> => {
  if (count <= 0) {
    return Option.none();
  }

  const canvas = document.createElement("canvas");

  canvas.width = 64;
  canvas.height = 64;

  const context = canvas.getContext("2d");

  if (context === null) {
    return Option.none();
  }

  context.fillStyle = "#e5484d";
  context.beginPath();
  context.arc(32, 32, 28, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "white";
  context.font = `600 ${count > 9 ? 30 : 40}px "Segoe UI", sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(count > 9 ? "9+" : String(count), 32, 34);

  return Option.some(canvas.toDataURL("image/png"));
};

export const applyFaviconBadge = (count: number): void => {
  const existing = Option.fromNullOr(
    document.head.querySelector<HTMLLinkElement>(`link[${BADGE_ATTRIBUTE}]`)
  );

  Option.match(badgeImage(count), {
    onNone: () => {
      Option.map(existing, (link) => {
        link.remove();
      });
    },
    onSome: (image) => {
      const badge = Option.getOrElse(existing, () =>
        document.createElement("link")
      );

      badge.setAttribute(BADGE_ATTRIBUTE, "");
      badge.rel = "icon";
      badge.type = "image/png";
      badge.href = image;
      document.head.append(badge);
    },
  });
};
