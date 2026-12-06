/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return, typescript/strict-boolean-expressions, unicorn/require-post-message-target-origin */

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

const pathOf = (value) => {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//")
  ) {
    return "/";
  }

  try {
    const url = new URL(value, self.location.origin);

    return url.origin === self.location.origin
      ? url.pathname + url.search + url.hash
      : "/";
  } catch {
    return "/";
  }
};

const readPush = (event) => {
  try {
    const data = event.data ? event.data.json() : {};

    return typeof data === "object" && data !== null ? data : {};
  } catch {
    return { body: event.data ? event.data.text() : "" };
  }
};

const showBadge = async (count) => {
  if (typeof count !== "number" || !("setAppBadge" in self.navigator)) {
    return;
  }

  try {
    await (count > 0
      ? self.navigator.setAppBadge(count)
      : self.navigator.clearAppBadge());
  } catch {}
};

self.addEventListener("push", (event) => {
  const data = readPush(event);

  const title =
    typeof data.title === "string" && data.title !== "" ? data.title : "Cairn";

  const tag =
    typeof data.tag === "string" && data.tag !== "" ? data.tag : undefined;

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body: typeof data.body === "string" ? data.body : "",
        tag,
        renotify: tag !== undefined,
        icon: "/icons/icon-192.png",
        data: { url: pathOf(data.url) },
      }),
      showBadge(data.badge),
    ])
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const path = pathOf(event.notification.data && event.notification.data.url);

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      const open = windows.find(
        (client) => new URL(client.url).origin === self.location.origin
      );

      if (open) {
        await open.focus();
        open.postMessage({ type: "open", url: path });
      } else {
        await self.clients.openWindow(path);
      }
    })()
  );
});
