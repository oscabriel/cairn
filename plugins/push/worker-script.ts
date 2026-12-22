export const WORKER_SCRIPT = `
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  const { title, body, tag, path } = event.data.json();

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      renotify: true,
      icon: "/icons/icon-192.png",
      data: { path },
    })
  );
});

const open = async (path) => {
  const target = new URL(path, self.location.origin);

  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });

  const shown = windows.find(
    (window) => new URL(window.url).pathname === target.pathname
  );

  await (shown === undefined
    ? self.clients.openWindow(target.href)
    : shown.focus());
};

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data.path));
});
`;
