import * as Domain from "@alchemy.run/domain";
import { Forbidden } from "@cairn/domain/Auth";
import { describe, expect, it } from "@effect/vitest";
import { HttpClientError } from "effect/http";
import { RpcClientError } from "effect/rpc";

import { domainFailureOf } from "../src/DomainClient.ts";
import { testLimit } from "./TestKit.ts";

const QUICK_LIMIT = testLimit(5000);

const transport = (kind: HttpClientError.HttpClientErrorSchema["kind"]) =>
  new RpcClientError.RpcClientError({
    reason: new HttpClientError.HttpClientErrorSchema({ kind }),
  });

const shapeOf = (error: unknown) => {
  const failure = domainFailureOf(error, "reading thread thread-garden");

  return { reason: failure.reason, retryable: failure.retryable };
};

describe("a domain call's failure", () => {
  it(
    "is named by what went wrong, not always as a version mismatch",
    () => {
      expect({
        forbidden: shapeOf(new Forbidden({ reason: "device_revoked" })),
        dropped: shapeOf(transport("TransportError")),
        garbled: shapeOf(transport("DecodeError")),
        defect: shapeOf(
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: "Error decoding HTTP response",
              cause: undefined,
            }),
          })
        ),
        slow: shapeOf(
          new Domain.ConsistencyTimeout({
            view: "WorkflowRunsView",
            key: "brain",
            stream: "Workflow/wf-1",
            version: 3,
          })
        ),
        rejected: shapeOf({ _tag: "WorkflowNotFound" }),
      }).toStrictEqual({
        forbidden: { reason: "unauthorized", retryable: false },
        dropped: { reason: "unreachable", retryable: true },
        garbled: { reason: "bad_response", retryable: false },
        defect: { reason: "bad_response", retryable: false },
        slow: { reason: "refused", retryable: true },
        rejected: { reason: "refused", retryable: false },
      });
    },
    QUICK_LIMIT
  );
});
