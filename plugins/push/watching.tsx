import type { SessionId } from "@earendil-works/pi-roam/v1";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useSyncExternalStore } from "react";

import { Watching } from "./contract.ts";

const NOTHING: ReadonlyArray<never> = [];

const onVisibility = (changed: () => void): (() => void) => {
  document.addEventListener("visibilitychange", changed);

  return () => {
    document.removeEventListener("visibilitychange", changed);
  };
};

const isVisible = (): boolean => document.visibilityState === "visible";

const Watch = ({ session }: { readonly session: SessionId }) => {
  const visible = useSyncExternalStore(onVisibility, isVisible);

  useHeld(Watching, visible ? { session } : undefined, NOTHING);

  return null;
};

export const WatchSession = ({ where }: ComposerButtonProps) =>
  where.session === undefined ? null : (
    <Watch key={where.workspace} session={sessionOf(where.workspace)} />
  );
