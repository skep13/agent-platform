const SHELL = [];
const CACHE = "phone-shell-development";
const CACHE_FAMILY = "phone-shell-";
const PAGES = ["/", "/index.html"];
const TITLES = ["Approval requested", "Task finished", "Task failed"];
const FALLBACK_TITLE = "New activity";
const ICON = "/icon-192.png";
const TASK_ID = /^[A-Za-z0-9-]{1,100}$/;

const isShellRequest = (request, url) => request.method === "GET" && url.origin === self.location.origin && !url.search && SHELL.includes(url.pathname);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  const stale = (key) => key.startsWith(CACHE_FAMILY) && key !== CACHE;
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter(stale).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (!isShellRequest(event.request, url)) return;
  const cached = () => caches.open(CACHE).then((cache) => cache.match(url.pathname));
  if (PAGES.includes(url.pathname)) {
    event.respondWith(fetch(event.request).catch(() => cached()));
    return;
  }
  event.respondWith(cached().then((hit) => hit ?? fetch(event.request)));
});

function readPayload(data) {
  try {
    return data ? data.json() : null;
  } catch {
    return null;
  }
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event.data);
  const known = payload !== null && typeof payload === "object" && TITLES.includes(payload.title) && typeof payload.taskId === "string" && TASK_ID.test(payload.taskId);
  const shown = known
    ? self.registration.showNotification(payload.title, { icon: ICON, tag: `${payload.taskId}:${payload.title}`, data: { taskId: payload.taskId } })
    : self.registration.showNotification(FALLBACK_TITLE, { icon: ICON, tag: "activity", data: {} });
  event.waitUntil(shown);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const id = event.notification.data?.taskId;
  const target = typeof id === "string" && TASK_ID.test(id) ? new URL(`/#phone/task/${id}`, self.location.origin).href : null;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
    const open = windows.find((window) => new URL(window.url).origin === self.location.origin);
    if (!open) return self.clients.openWindow(target ?? new URL("/#phone", self.location.origin).href);
    if (!target) return open.focus();
    const moved = await open.navigate(target).catch(() => null);
    return moved ? moved.focus() : self.clients.openWindow(target);
  }));
});
