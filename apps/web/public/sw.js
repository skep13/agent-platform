const SHELL = [];
const CACHE = "phone-shell-development";
const CACHE_FAMILY = "phone-shell-";
const PAGES = ["/", "/index.html"];
const TITLES = ["Approval requested", "Task finished", "Task failed"];
const FALLBACK_TITLE = "New activity";
const ICON = "/look/logo"; // the owner's own, or the core sends on to the one it comes with
const ALERTS = {
  runs: { title: "Run alert", hash: "#phone/runs" },
  watchers: { title: "Watcher alert", hash: "#phone/watchers" },
  bottlenecks: { title: "Bottleneck warning", hash: "#phone/watchers" },
  held: { title: "Alerts held during quiet hours", hash: "#phone/watchers" },
};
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

const alertOf = (payload) => (payload !== null && typeof payload === "object" && typeof payload.alert === "string" && Object.hasOwn(ALERTS, payload.alert) && ALERTS[payload.alert].title === payload.title ? payload.alert : null);

self.addEventListener("push", (event) => {
  const payload = readPayload(event.data);
  const alert = alertOf(payload);
  if (alert) {
    event.waitUntil(self.registration.showNotification(ALERTS[alert].title, { icon: ICON, tag: `alert:${alert}`, data: { alert } }));
    return;
  }
  const known = payload !== null && typeof payload === "object" && TITLES.includes(payload.title) && typeof payload.taskId === "string" && TASK_ID.test(payload.taskId);
  const shown = known
    ? self.registration.showNotification(payload.title, { icon: ICON, tag: `${payload.taskId}:${payload.title}`, data: { taskId: payload.taskId } })
    : self.registration.showNotification(FALLBACK_TITLE, { icon: ICON, tag: "activity", data: {} });
  event.waitUntil(shown);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const id = event.notification.data?.taskId;
  const alert = event.notification.data?.alert;
  const alertHash = typeof alert === "string" && Object.hasOwn(ALERTS, alert) ? ALERTS[alert].hash : null;
  const target = typeof id === "string" && TASK_ID.test(id) ? new URL(`/#phone/task/${id}`, self.location.origin).href : alertHash ? new URL(`/${alertHash}`, self.location.origin).href : null;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
    const open = windows.find((window) => new URL(window.url).origin === self.location.origin);
    if (!open) return self.clients.openWindow(target ?? new URL("/#phone", self.location.origin).href);
    if (!target) return open.focus();
    const moved = await open.navigate(target).catch(() => null);
    return moved ? moved.focus() : self.clients.openWindow(target);
  }));
});
