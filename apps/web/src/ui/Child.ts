import type { View } from "effect/ui";

export type Child<Msg = never, R = never> = View.Input<Msg, R>;
