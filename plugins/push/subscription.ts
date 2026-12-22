import type { Subscription } from "./contract.ts";
import { WORKER_FOLDER, WORKER_PATH } from "./contract.ts";

export const canNotify = (): boolean =>
  "serviceWorker" in navigator &&
  "PushManager" in globalThis &&
  "Notification" in globalThis;

const registered = async (): Promise<ServiceWorkerRegistration | undefined> =>
  await navigator.serviceWorker.getRegistration(WORKER_FOLDER);

export const currentSubscription =
  async (): Promise<PushSubscription | null> => {
    const registration = await registered();

    return registration?.scope.endsWith(WORKER_FOLDER) === true
      ? await registration.pushManager.getSubscription()
      : null;
  };

const keyBytes = (key: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(
    atob(key.replaceAll("-", "+").replaceAll("_", "/")),
    (letter) => letter.codePointAt(0) ?? 0
  );

const active = async (
  registration: ServiceWorkerRegistration
): Promise<void> => {
  const worker = registration.installing ?? registration.waiting;

  if (registration.active !== null || worker === null) {
    return;
  }

  const { promise, resolve } = Promise.withResolvers<undefined>();

  worker.addEventListener("statechange", () => {
    if (worker.state === "activated" || worker.state === "redundant") {
      resolve(undefined);
    }
  });

  await promise;
};

export const subscribe = async (key: string): Promise<PushSubscription> => {
  const registration = await navigator.serviceWorker.register(WORKER_PATH, {
    scope: WORKER_FOLDER,
  });

  await active(registration);

  return await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(key),
  });
};

export const wireOf = (subscription: PushSubscription): Subscription => {
  const { endpoint, keys } = subscription.toJSON();

  return {
    endpoint: endpoint ?? "",
    p256dh: keys?.p256dh ?? "",
    auth: keys?.auth ?? "",
  };
};
