import { DOCUMENT_SCHEMAS } from "@cairn/protocol/JsonSchema";
import { VISIBLE_DOCUMENTS } from "@cairn/protocol/Thread";
import { assert, describe, it } from "@effect/vitest";

import { featureHooksOf } from "../ExtensionSet.ts";
import { FEATURES } from "../Features.ts";
import { THREAD_DOCUMENTS } from "./PiDurableHarness.ts";

describe("the thread stream's documents", () => {
  it("are every cairn.* kind a client may see, each with its protocol schema", () => {
    const streamed = [
      ...THREAD_DOCUMENTS,
      ...featureHooksOf(FEATURES).documents,
    ].map((token) => token.definition.kind);

    assert.sameMembers(
      streamed,
      VISIBLE_DOCUMENTS.filter((kind) => kind.startsWith("cairn."))
    );
    assert.lengthOf(new Set(streamed), streamed.length);

    const described = new Set(DOCUMENT_SCHEMAS.map(([kind]) => kind));

    assert.deepStrictEqual(
      streamed.filter((kind) => !described.has(kind)),
      []
    );
  });
});
