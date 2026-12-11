import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { Message } from "../src/timeline/list/Message.ts";
import { Place } from "../src/timeline/list/Model.ts";
import { bindList, ROW_KEY } from "../src/timeline/list/Place.ts";

const ROW_PX = 100;

const VIEWPORT_PX = 1000;

interface Bound {
  readonly scroller: HTMLElement;
  readonly messages: Array<Message>;
  readonly release: () => void;
}

const bounds: Array<Bound> = [];

const placeRow = (scroller: HTMLElement, row: HTMLElement) => {
  row.getBoundingClientRect = () => {
    const index = [...scroller.children].indexOf(row);

    return new DOMRect(0, index * ROW_PX - scroller.scrollTop, 800, ROW_PX);
  };
};

const rowOf = (scroller: HTMLElement, key: string): HTMLElement => {
  const row = document.createElement("div");

  row.setAttribute(`data-${ROW_KEY}`, key);
  row.textContent = `Row ${key}`;
  placeRow(scroller, row);

  return row;
};

const boundList = (
  keys: ReadonlyArray<string>,
  data: Record<string, string>
): Bound => {
  const scroller = document.createElement("div");

  Object.defineProperties(scroller, {
    clientHeight: { get: () => VIEWPORT_PX },
    clientWidth: { get: () => 800 },
    scrollHeight: {
      get: () => scroller.children.length * ROW_PX + VIEWPORT_PX,
    },
  });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 800, VIEWPORT_PX);
  Object.assign(scroller.dataset, data);
  document.body.append(scroller);
  scroller.append(...keys.map((key) => rowOf(scroller, key)));

  const messages: Array<Message> = [];
  const release = bindList(scroller, (message) => {
    messages.push(message);
  });
  const bound = { scroller, messages, release };

  bounds.push(bound);

  return bound;
};

const anchoredOn = (key: string) =>
  boundList(
    Array.from({ length: 6 }, (_, index) => `r${String(index)}`),
    {
      following: "false",
      anchored: "true",
      placeKey: key,
      placeOffset: "24",
    }
  );

const lastPlace = (bound: Bound): Option.Option<Place> =>
  Option.fromUndefinedOr(
    bound.messages
      .flatMap((message) =>
        message._tag === "Scrolled" ? [message.place] : []
      )
      .at(-1)
  );

const settled = Effect.sleep("5 millis");

const bindsCleanly = () => {
  beforeEach(() => {
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: new EventTarget(),
    });
  });

  afterEach(() => {
    for (const bound of bounds.splice(0)) {
      bound.release();
      bound.scroller.remove();
    }

    document.getSelection()?.removeAllRanges();
  });
};

describe("an anchored list bound to its scroller", () => {
  bindsCleanly();

  it("frames the anchored row 24 px from the top when it binds", () => {
    const bound = anchoredOn("r5");

    assert.strictEqual(bound.scroller.scrollTop, 5 * ROW_PX - 24);
  });

  it("lets a touch drag scroll it away, and releases the anchor", () => {
    const bound = anchoredOn("r5");

    bound.scroller.dispatchEvent(new Event("touchstart"));
    window.dispatchEvent(new Event("pointercancel"));
    bound.scroller.scrollTop = 300;
    bound.scroller.dispatchEvent(new Event("scroll"));
    bound.scroller.scrollTop = 250;
    bound.scroller.dispatchEvent(new Event("scroll"));

    assert.strictEqual(bound.scroller.scrollTop, 250);
    assert.deepStrictEqual(
      lastPlace(bound),
      Option.some(Place.Row({ key: "r2", offset: -50 }))
    );
  });

  it("lets a scroll it did not make, such as a link inside a message, move it", () => {
    const bound = anchoredOn("r5");

    bound.scroller.scrollTop = 100;
    bound.scroller.dispatchEvent(new Event("scroll"));

    assert.strictEqual(bound.scroller.scrollTop, 100);
    assert.deepStrictEqual(
      lastPlace(bound),
      Option.some(Place.Row({ key: "r1", offset: 0 }))
    );
  });

  it.live("moves the anchor to the row the view names in data-place-key", () =>
    Effect.gen(function* () {
      const bound = anchoredOn("r5");
      const replacement = rowOf(bound.scroller, "entry:5");

      bound.scroller.children[5]?.replaceWith(replacement);
      bound.scroller.dataset.placeKey = "entry:5";
      yield* settled;

      assert.deepStrictEqual(
        lastPlace(bound),
        Option.some(Place.Anchored({ key: "entry:5", offset: 24 }))
      );
      assert.strictEqual(bound.scroller.scrollTop, 5 * ROW_PX - 24);
    })
  );

  it.live("keeps its anchor while the anchored row is briefly absent", () =>
    Effect.gen(function* () {
      const bound = anchoredOn("r5");

      bound.scroller.children[5]?.remove();
      yield* settled;
      bound.scroller.dispatchEvent(new Event("touchstart"));

      assert.deepStrictEqual(
        lastPlace(bound),
        Option.some(Place.Anchored({ key: "r5", offset: 24 }))
      );
    })
  );

  it.live("hands over to the end when the view reports it following", () =>
    Effect.gen(function* () {
      const bound = anchoredOn("r5");

      bound.scroller.dataset.following = "true";
      yield* settled;

      assert.deepStrictEqual(lastPlace(bound), Option.some(Place.End()));
      assert.strictEqual(bound.scroller.scrollTop, bound.scroller.scrollHeight);
    })
  );
});

describe("a selection across the list", () => {
  bindsCleanly();

  it.live("reports the rows it covers, and none once it collapses", () =>
    Effect.gen(function* () {
      const bound = anchoredOn("r5");
      const [first, second] = [
        bound.scroller.children[1]?.firstChild,
        bound.scroller.children[3]?.firstChild,
      ];
      const range = document.createRange();
      const selection = document.getSelection();

      assert.isDefined(first);
      assert.isDefined(second);

      if (
        first === undefined ||
        first === null ||
        second === undefined ||
        second === null ||
        selection === null
      ) {
        return;
      }

      range.setStart(first, 2);
      range.setEnd(second, 3);
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      yield* settled;

      const selected = bound.messages.filter(
        (message) => message._tag === "Selected"
      );

      selection.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
      yield* settled;

      assert.deepStrictEqual(
        selected.at(-1),
        Message.Selected({ keys: ["r1", "r2", "r3"] })
      );
      assert.deepStrictEqual(
        bound.messages.findLast((message) => message._tag === "Selected"),
        Message.Selected({ keys: [] })
      );
    })
  );
});
