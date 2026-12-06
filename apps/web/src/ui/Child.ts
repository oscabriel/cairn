// The child a view helper accepts: any `effect/ui` view input (an element, child component,
// text, array, or empty hole).

import type { View } from "effect/ui";

/** An element, child component, text, array, or empty hole. */
export type Child<Msg = never, R = never> = View.Input<Msg, R>;
