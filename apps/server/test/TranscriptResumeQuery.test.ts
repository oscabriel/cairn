import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { HttpServerRequest } from "effect/http";

import { resumePointOf } from "../src/routes/TranscriptRoutes.ts";

const dialed = (search: string) =>
  resumePointOf(
    HttpServerRequest.fromWeb(
      new Request(`http://cairn.test/api/threads/thr_1/transcript${search}`)
    )
  );

describe("the transcript socket's resume point", () => {
  it("reads the last entry a client holds from its dial", () => {
    assert.deepStrictEqual(
      dialed("?ticket=t&afterEntryId=104&afterOffset=4"),
      Option.some({ afterEntryId: 104, afterOffset: 4 })
    );
  });

  it("resumes nothing when the dial names no entry, half of one, or a stray one", () => {
    assert.deepStrictEqual(
      [
        dialed("?ticket=t"),
        dialed("?afterEntryId=104"),
        dialed("?afterOffset=4"),
        dialed("?afterEntryId=-1&afterOffset=4"),
        dialed("?afterEntryId=104&afterOffset=1.5"),
      ],
      [
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
      ]
    );
  });
});
