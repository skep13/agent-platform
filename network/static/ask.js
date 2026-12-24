// A small chat icon in the corner of some of our own pages. It opens the help assistant (support/), which can sum up the page,
// explain it and answer questions. The assistant is kept in a frame from another address, so it can't see or touch the page or
// anyone's account: it is only told which page this is. Nothing loads until the icon is pressed.
// Copies of Annex that other people run don't show it: it only knows about these sites.
(() => {
  const home = document.currentScript?.dataset.helper ?? (/(^|\.)roomofais\.xyz$/.test(location.hostname) ? "https://helper.roomofais.xyz" : "");
  if (!home) return;
  const where = location.hostname.replace(/^www\./, "") + location.pathname.replace(/\/$/, "");
  // The pages it knows (support/pages.py).
  const KNOWN = ["roomofais.xyz", "roomofais.xyz/platform", "roomofais.xyz/platform/annex", "roomofais.xyz/platform/oriel", "network.roomofais.xyz", "network.roomofais.xyz/tools", "network.roomofais.xyz/desktop", "network.roomofais.xyz/help", "network.roomofais.xyz/privacy", "network.roomofais.xyz/terms"];
  if (!KNOWN.includes(where) && !document.currentScript?.dataset.helper) return;
  let panel, button, ready;
  const shut = () => { panel.hidden = true; button.setAttribute("aria-expanded", "false"); button.focus(); };
  const open = () => {
    if (panel && !panel.hidden) return shut();
    button.setAttribute("aria-expanded", "true");
    if (panel) { panel.hidden = false; return panel.querySelector("iframe")?.focus(); }
    panel = document.createElement("section");
    panel.id = "helper";
    panel.setAttribute("aria-label", "Help with this page");
    panel.innerHTML = `<button type="button" aria-label="Close">&times;</button><iframe title="Help assistant" src="${home}/?page=${encodeURIComponent(where)}" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"></iframe>`;
    panel.firstChild.addEventListener("click", shut);
    document.body.append(panel);
    setTimeout(() => {
      if (ready) return;
      const p = document.createElement("p");
      p.innerHTML = 'The assistant isn\'t answering just now. Try the <a href="https://network.roomofais.xyz/help">help page</a>, or email <a href="mailto:support@roomofais.xyz">support@roomofais.xyz</a>.';
      panel.querySelector("iframe").replaceWith(p);
    }, 10000);
  };
  addEventListener("message", (e) => {
    if (e.origin !== home || !panel) return;
    if (e.data === "helper-ready") ready = true;
    if (e.data === "helper-close") shut();
  });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && panel && !panel.hidden) shut(); });
  const start = () => {
    const style = document.createElement("style");
    style.textContent = `#helper-open,#helper{position:fixed;right:max(16px,env(safe-area-inset-right));z-index:45;border:1px solid var(--line);background:var(--panel);color:var(--text);box-shadow:0 8px 30px rgb(0 0 0/.25)}
#helper-open{bottom:calc(16px + env(safe-area-inset-bottom));display:grid;place-items:center;width:48px;height:48px;min-height:0;margin:0;padding:0;border-radius:99px;cursor:pointer}#helper-open svg{width:22px;height:22px}#helper-open:hover{border-color:var(--accent-text)}
#helper-open:focus-visible,#helper button:focus-visible{outline:2px solid var(--accent-text);outline-offset:2px}
#helper{bottom:calc(76px + env(safe-area-inset-bottom));width:min(24rem,calc(100vw - 32px));height:min(36rem,calc(100dvh - 108px));border-radius:20px;overflow:hidden}#helper[hidden]{display:none}
#helper iframe{display:block;width:100%;height:100%;border:0}#helper p{margin:0;padding:56px 20px 20px;font:15px/1.5 system-ui,sans-serif}#helper a{color:var(--accent-text)}
#helper>button{position:absolute;top:8px;right:8px;width:44px;height:44px;min-height:0;margin:0;padding:0;border:0;border-radius:99px;background:none;color:inherit;font:26px/1 system-ui,sans-serif;cursor:pointer}@media print{#helper-open,#helper{display:none}}`;
    button = document.createElement("button");
    button.type = "button"; button.id = "helper-open"; button.title = "Help with this page"; button.setAttribute("aria-label", "Help with this page");
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.4-2.8A7.5 7.5 0 1 1 20 11.5Z"/><path d="M9.5 10h6M9.5 13h4"/></svg>';
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", open);
    document.head.append(style);
    document.body.append(button);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", start);
  else start();
})();
