import { Option } from "effect";
import type { HttpServerRequest } from "effect/http";

export const pathnameOf = (url: string) => {
  const end = url.search(/[?#]/u);

  return end === -1 ? url : url.slice(0, end);
};

export const forwardedPeer = (request: HttpServerRequest.HttpServerRequest) => {
  const forwarded = request.headers["x-forwarded-for"];

  return forwarded === undefined
    ? request.remoteAddress
    : Option.fromNullishOr(forwarded.split(",").at(-1)?.trim());
};
