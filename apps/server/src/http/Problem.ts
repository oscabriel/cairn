import { HttpServerResponse } from "effect/http";

export const problemWith = (
  status: number,
  code: string,
  message: string,
  fields: Readonly<Record<string, string | null>>
) =>
  HttpServerResponse.jsonUnsafe(
    { code, message, retryable: status >= 500, ...fields },
    { status, headers: { "cache-control": "no-store" } }
  );

export const problem = (status: number, code: string, message: string) =>
  problemWith(status, code, message, {});
