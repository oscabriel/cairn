/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return, typescript/strict-boolean-expressions */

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

    return url.origin === self.location.origin && !url.pathname.startsWith("//")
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

const ANSWER_MILLIS = 1000;

const answerOf = async (client, question) => {
  const reply = Promise.withResolvers();
  const channel = new MessageChannel();

  const timer = setTimeout(() => {
    reply.resolve();
  }, ANSWER_MILLIS);

  channel.port1.addEventListener("message", (event) => {
    reply.resolve(event.data);
  });
  channel.port1.start();

  try {
    client.postMessage(question, [channel.port2]);

    return await reply.promise;
  } finally {
    clearTimeout(timer);
    channel.port1.close();
  }
};

const threadShownBy = async (client) => {
  try {
    const answer = await answerOf(client, { type: "shown" });

    return answer && typeof answer.threadId === "string" ? answer.threadId : "";
  } catch {
    return "";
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

const appWindows = async () => {
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });

  return windows.filter(
    (client) => new URL(client.url).origin === self.location.origin
  );
};

const focusWindow = async (client) => {
  try {
    await client.focus();
  } catch {}
};

const takesOpen = async (client, request) => {
  try {
    return (
      (await answerOf(client, request)) !== undefined ||
      (await self.clients.get(client.id)) !== undefined
    );
  } catch {
    return false;
  }
};

const openElsewhere = async (left, request) => {
  try {
    const windows = await appWindows();
    const next = windows.find((client) => client.id !== left);

    if (next) {
      await focusWindow(next);
      next.postMessage(request, []);

      return;
    }
  } catch {}

  try {
    await self.clients.openWindow(request.url);
  } catch {}
};

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const path = pathOf(event.notification.data && event.notification.data.url);

  event.waitUntil(
    (async () => {
      const [open] = await appWindows();

      if (open === undefined) {
        await self.clients.openWindow(path);

        return;
      }

      const request = { type: "open", url: path };

      await focusWindow(open);

      if (!(await takesOpen(open, request))) {
        await openElsewhere(open.id, request);
      }
    })()
  );
});
