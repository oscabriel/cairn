import type { PushSubscriptionInput } from "@cairn/protocol/Push";
import { Duration, Effect, Option, Predicate, Schema } from "effect";

import { mintUuid7 } from "../composer/Ids.ts";

export class PushDeviceError extends Schema.TaggedError<PushDeviceError>()(
  "PushDeviceError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

const READY_TIMEOUT = Duration.seconds(10);

export const DEVICE_ID_KEY = "cairn:push-device:v1";

export const PUSH_WANTED_KEY = "cairn:push-wanted:v1";

export const SERVICE_WORKER_PATH = "/sw.js";

export const PushSupport = Schema.Literals([
  "unsupported",
  "needs-home-screen",
  "supported",
]);

export type PushSupport = typeof PushSupport.Type;

export const PushPermission = Schema.Literals(["default", "granted", "denied"]);

export type PushPermission = typeof PushPermission.Type;

const isIos = (): boolean =>
  /iPad|iPhone|iPod/u.test(navigator.userAgent) ||
  (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

const isStandalone = (): boolean =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (Predicate.hasProperty(navigator, "standalone") &&
    navigator.standalone === true);

export const isPushSupported = (): boolean =>
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

export const pushSupport = (): PushSupport => {
  if (isPushSupported()) {
    return "supported";
  }

  return isIos() && !isStandalone() ? "needs-home-screen" : "unsupported";
};

export const currentPermission = (): PushPermission =>
  "Notification" in window ? Notification.permission : "default";

const failed =
  (what: string) =>
  (cause: unknown): PushDeviceError =>
    new PushDeviceError({
      message: `${what}${Predicate.isError(cause) ? `: ${cause.message}` : "."}`,
      cause,
    });

export const registerServiceWorker = Effect.gen(function* () {
  if (!("serviceWorker" in navigator)) {
    return;
  }

  yield* Effect.tryPromise({
    try: async () =>
      await navigator.serviceWorker.register(SERVICE_WORKER_PATH, {
        scope: "/",
      }),
    catch: failed("The service worker did not register"),
  });
});

const ready = Effect.tryPromise({
  try: async () => await navigator.serviceWorker.ready,
  catch: failed("The service worker did not start"),
}).pipe(
  Effect.timeoutOrElse({
    duration: READY_TIMEOUT,
    orElse: () =>
      Effect.fail(
        new PushDeviceError({
          message: "The service worker did not start within 10 seconds.",
          cause: undefined,
        })
      ),
  })
);

const keyBytes = (base64url: string): Uint8Array<ArrayBuffer> => {
  const base64 = base64url
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(base64url.length / 4) * 4, "=");

  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.codePointAt(index) ?? 0;
  }

  return bytes;
};

const isBoundTo = (
  subscription: PushSubscription,
  publicKey: string
): boolean => {
  const bound = subscription.options.applicationServerKey;

  if (bound === null) {
    return false;
  }

  const left = new Uint8Array(bound);
  const right = keyBytes(publicKey);

  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
};

export const subscriptionInput = (
  subscription: PushSubscription
): PushSubscriptionInput => {
  const json = subscription.toJSON();

  return {
    endpoint: subscription.endpoint,
    keys: {
      p256dh: json.keys?.p256dh ?? "",
      auth: json.keys?.auth ?? "",
    },
  };
};

export interface CurrentSubscription {
  readonly subscription: PushSubscriptionInput;
  readonly replaced: Option.Option<string>;
}

export const currentSubscription = Effect.fn("PushDevice.currentSubscription")(
  function* (publicKey: string) {
    const registration = yield* ready;

    const existing = yield* Effect.tryPromise({
      try: async () => await registration.pushManager.getSubscription(),
      catch: failed("The browser could not read its push subscription"),
    });

    if (existing !== null && isBoundTo(existing, publicKey)) {
      return {
        subscription: subscriptionInput(existing),
        replaced: Option.none(),
      };
    }

    if (existing !== null) {
      yield* Effect.tryPromise({
        try: async () => await existing.unsubscribe(),
        catch: failed("The browser could not drop its old push subscription"),
      });
    }

    const made = yield* Effect.tryPromise({
      try: async () =>
        await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(publicKey),
        }),
      catch: failed("The browser refused the push subscription"),
    });

    return {
      subscription: subscriptionInput(made),
      replaced: Option.map(
        Option.fromNullishOr(existing),
        ({ endpoint }) => endpoint
      ),
    };
  }
);

export const requestPermission = Effect.tryPromise({
  try: async () => await Notification.requestPermission(),
  catch: failed("The browser did not ask for the notification permission"),
});

export const unsubscribeDevice = Effect.gen(function* () {
  const registration = yield* ready;

  const existing = yield* Effect.tryPromise({
    try: async () => await registration.pushManager.getSubscription(),
    catch: failed("The browser could not read its push subscription"),
  });

  if (existing === null) {
    return Option.none<string>();
  }

  yield* Effect.tryPromise({
    try: async () => await existing.unsubscribe(),
    catch: failed("The browser could not drop its push subscription"),
  });

  return Option.some(existing.endpoint);
});

export const setAppBadge = (count: number) =>
  Effect.tryPromise(async () => {
    if (!("setAppBadge" in navigator)) {
      return;
    }

    await (count > 0
      ? navigator.setAppBadge(count)
      : navigator.clearAppBadge());
  }).pipe(Effect.ignore);

const DeviceId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{8,64}$/u)
);

const isDeviceId = Schema.is(DeviceId);

const freshId = Effect.map(mintUuid7, (id) => id.replaceAll("-", ""));

export const loadDeviceId = Effect.gen(function* () {
  const made = yield* freshId;

  return yield* Effect.try(() => {
    const stored = localStorage.getItem(DEVICE_ID_KEY);

    if (stored !== null && isDeviceId(stored)) {
      return stored;
    }

    localStorage.setItem(DEVICE_ID_KEY, made);

    return made;
  }).pipe(Effect.orElseSucceed(() => made));
});

export const loadPushWanted = Effect.try(
  () => localStorage.getItem(PUSH_WANTED_KEY) === "1"
).pipe(Effect.orElseSucceed(() => false));

export const savePushWanted = (wanted: boolean) =>
  Effect.try(() => {
    if (wanted) {
      localStorage.setItem(PUSH_WANTED_KEY, "1");
    } else {
      localStorage.removeItem(PUSH_WANTED_KEY);
    }
  }).pipe(Effect.ignore);
