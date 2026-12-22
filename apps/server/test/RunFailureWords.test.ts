import type { RunTask } from "@cairn/harness/pi/RunLedger";
import { settlementOf } from "@cairn/harness/pi/RunSettlement";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

const failedWith = (message: Option.Option<string>): RunTask => ({
  id: 7,
  conversationId: 3,
  status: "terminal",
  startedAt: Option.none(),
  endedAt: Option.none(),
  outcome: Option.some({ status: "failed", message }),
});

const wordsOf = (message: string): Option.Option<string> =>
  Option.flatMap(
    settlementOf(failedWith(Option.some(message))),
    (settlement) => settlement.errorDetail
  );

describe("a failed run's recorded words", () => {
  it("keep a message of 500 characters whole", () => {
    const message = "a".repeat(500);

    assert.deepStrictEqual(wordsOf(message), Option.some(message));
  });

  it("cut a longer message to 500 characters ending in an ellipsis", () => {
    assert.deepStrictEqual(
      wordsOf("b".repeat(501)),
      Option.some(`${"b".repeat(499)}…`)
    );
  });

  it("are none when the message is empty, blank or absent", () => {
    assert.deepStrictEqual(
      [
        wordsOf(""),
        wordsOf("   "),
        Option.flatMap(
          settlementOf(failedWith(Option.none())),
          (settlement) => settlement.errorDetail
        ),
      ],
      [Option.none(), Option.none(), Option.none()]
    );
  });

  it("redact every key-shaped string", () => {
    const secrets = [
      "Bearer abc.DEF-123_token",
      "bearer abc.def-123_token",
      "sk-ant-api03-0123456789abcdef",
      "pk_live_0123456789abcdef",
      "rk_test_0123456789abcdef",
      "ghp_0123456789abcdefABCDEF",
      "gho_0123456789abcdefABCDEF",
      "github_pat_11ABCDEFG0123456789_abcdef",
      "xoxb-123456789012-abcdefABCDEF",
      "AIzaSyA0123456789abcdefghijklmnopqrstu",
      "x-api-key: 0123456789abcdef",
      "api_key=0123456789abcdef",
    ];

    assert.deepStrictEqual(
      secrets.map((secret) => wordsOf(`refused (${secret}) for this request`)),
      secrets.map(() => Option.some("refused ([redacted]) for this request"))
    );
  });

  it("redact the credentials in a URL and keep its host", () => {
    assert.deepStrictEqual(
      wordsOf("could not reach https://cairn:hunter22@proxy.example/v1"),
      Option.some("could not reach https://[redacted]@proxy.example/v1")
    );
  });

  it("leave ordinary words alone", () => {
    const message =
      "invalid_request_error: the task-runner skipped the risk-assessment step";

    assert.deepStrictEqual(wordsOf(message), Option.some(message));
  });
});
