// Asks once whether this site may save optional things in the browser, and keeps to the answer. Until someone
// accepts, nothing optional is saved. Signing in needs its own cookie either way. Load it before anything that saves.
//   mayKeep()     whether optional things may be saved
//   askChoices()  shows the question again (also <button data-choices>)
// <script src="/choices.js" data-offline="/sw.js"> also keeps an offline copy of the app, if that's accepted.
(() => {
  const NAME = "ar_choices", DAYS = 180;
  const OPTIONAL = ["snow", "ar-view", "ar-opts", "ar-citychat", "ar-name", "ar-steps", "release"];
  const offline = document.currentScript?.dataset.offline;
  const read = () => document.cookie.match(new RegExp(`(?:^|; )${NAME}=(yes|no)`))?.[1];
  const save = (answer) => {
    const rest = `; path=/; max-age=${DAYS * 86400}; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    // One answer for all of a domain's sites. A browser refuses this for a shared ending such as co.uk or an address.
    const domain = location.hostname.split(".").slice(-2).join(".");
    if (/\.[a-z]+$/i.test(domain)) document.cookie = `${NAME}=${answer}; domain=${domain}${rest}`;
    if (read() !== answer) document.cookie = `${NAME}=${answer}${rest}`;
  };
  const apply = () => {
    if (read() === "yes") {
      if (offline) navigator.serviceWorker?.register(offline).catch(() => {});
      return;
    }
    try { for (const k of OPTIONAL) localStorage.removeItem(k); } catch { /* storage is blocked, so there is nothing to remove */ }
    if (!offline) return;
    navigator.serviceWorker?.getRegistrations().then((all) => all.forEach((r) => r.unregister())).catch(() => {});
    if (window.caches) caches.keys().then((keys) => keys.forEach((k) => k.startsWith("annex-") && caches.delete(k))).catch(() => {});
  };
  window.mayKeep = () => read() === "yes";

  let box;
  window.askChoices = () => {
    if (box) return box.querySelector("button").focus();
    box = document.createElement("section");
    box.setAttribute("aria-label", "Cookies and saved choices");
    box.style.cssText = "position:fixed;z-index:60;left:12px;bottom:calc(12px + env(safe-area-inset-bottom));box-sizing:border-box;width:min(26rem,calc(100vw - 24px));padding:18px 20px;border:1px solid var(--line);border-radius:20px;background:var(--panel);color:var(--text);font-size:14px;line-height:1.5;box-shadow:0 12px 40px rgb(0 0 0/.3)";
    const button = "flex:1;min-height:44px;margin:0;border:1px solid var(--muted);border-radius:99px;background:var(--raised);color:var(--text);font:600 14px/1 inherit;font-family:inherit;cursor:pointer";
    box.innerHTML = `<p style="margin:0 0 6px;font-weight:600">Cookies</p>
<p style="margin:0 0 14px">Signing in uses a cookie we can't do without. May we also save your display choices on this device, and a copy of Annex for when you're offline? There are no ads and no tracking. <a href="${location.hostname.endsWith("roomofais.xyz") ? "https://network.roomofais.xyz" : ""}/privacy#cookies" style="color:var(--accent-text)">What is saved</a></p>
<div style="display:flex;gap:10px"><button type="button" value="no" style="${button}">Decline</button><button type="button" value="yes" style="${button}">Accept</button></div>`;
    box.addEventListener("click", (e) => {
      const answer = e.target.value;
      if (answer !== "yes" && answer !== "no") return;
      save(answer);
      apply();
      box.remove();
      box = null;
    });
    document.body.append(box);
  };
  apply();
  addEventListener("click", (e) => { if (e.target.closest?.("[data-choices]")) { window.askChoices(); box.querySelector("button").focus(); } });
  const start = () => { if (!read() && self === top) window.askChoices(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
