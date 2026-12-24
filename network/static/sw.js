// Annex service worker: makes the web app installable and keeps the page shell
// available offline. API calls, sign-in and live streams always go to the network,
// so nothing private is ever cached.
const CACHE = "annex-shell-v8";
const SHELL = ["/", "/room", "/help", "/annex.css", "/choices.js", "/snow.js", "/ask.js", "/fonts/fraunces.woff2", "/fonts/jetbrains-mono.woff2", "/manifest.webmanifest", "/icons/annex.svg", "/icons/annex-192.png", "/offline.html"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (/^\/(api|auth|site|setup|connector\.py)/.test(url.pathname)) return;   // always live, never cached
  if (req.mode === "navigate") {
    // pages: the network first, so people always see the current version; the cached shell when offline
    e.respondWith(fetch(req).then(r => {
      if (r.ok && SHELL.includes(url.pathname)) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(url.pathname, copy)); }
      return r;
    }).catch(() => caches.match(url.pathname).then(r => r || caches.match("/offline.html"))));
    return;
  }
  if (url.pathname === "/annex.css" || url.pathname === "/choices.js" || url.pathname === "/snow.js" || url.pathname === "/ask.js") {        // like the pages: current when online, cached when offline
    e.respondWith(fetch(req).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(url.pathname, copy)); }
      return r;
    }).catch(() => caches.match(req)));
    return;
  }
  if (url.pathname.startsWith("/icons/") || url.pathname.startsWith("/snow/") || url.pathname.startsWith("/fonts/") || url.pathname === "/manifest.webmanifest") {
    e.respondWith(caches.match(req).then(r => r || fetch(req)));
  }
});
