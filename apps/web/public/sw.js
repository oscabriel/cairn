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

const SHOWN_ANSWER_MILLIS = 1000;

const threadShownBy = async (client) => {
  const reply = Promise.withResolvers();
  const channel = new MessageChannel();

  const timer = setTimeout(() => {
    reply.resolve("");
  }, SHOWN_ANSWER_MILLIS);

  channel.port1.addEventListener("message", (event) => {
    reply.resolve(
      event.data && typeof event.data.threadId === "string"
        ? event.data.threadId
        : ""
    );
  });
  channel.port1.start();

  try {
    client.postMessage({ type: "shown" }, [channel.port2]);

    return await reply.promise;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
    channel.port1.close();
  }
};

const isWatched = async (threadIds) => {
  if (threadIds.length === 0) {
    return false;
  }

  try {
    const windows = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });

    const shown = await Promise.all(
      windows
        .filter(
          (client) =>
            client.focused === true && client.visibilityState === "visible"
        )
        .map(threadShownBy)
    );

    return shown.some((threadId) => threadIds.includes(threadId));
  } catch {
    return false;
  }
};

const nonEmptyString = (value) =>
  typeof value === "string" && value !== "" ? value : undefined;

self.addEventListener("push", (event) => {
  const data = readPush(event);

  const title = nonEmptyString(data.title) ?? "Cairn";

  const tag = nonEmptyString(data.tag);

  const threadIds = [nonEmptyString(data.sourceThreadId), tag].filter(
    (threadId) => threadId !== undefined
  );

  event.waitUntil(
    (async () => {
      const watched = await isWatched(threadIds);

      await Promise.all([
        watched
          ? undefined
          : self.registration.showNotification(title, {
              body: typeof data.body === "string" ? data.body : "",
              tag,
              renotify: tag !== undefined,
              icon: "/icons/icon-192.png",
              data: { url: pathOf(data.url) },
            }),
        showBadge(data.badge),
      ]);
    })()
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
