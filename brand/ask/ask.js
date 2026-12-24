// "Ask for help": a button on our own sites that opens the help assistant (support/) in a panel. The assistant is a page
// of its own at another address, so it can't see or touch the page it opens over. Nothing loads until it's pressed.
// Copies of Annex that other people run don't show it: it only knows about these sites.
(() => {
  const home = document.currentScript?.dataset.helper ?? (/(^|\.)roomofais\.xyz$/.test(location.hostname) ? "https://helper.roomofais.xyz" : "");
  if (!home) return;
  let panel, button, ready;
  const shut = () => { panel.hidden = true; button.setAttribute("aria-expanded", "false"); button.focus(); };
  const open = () => {
    if (panel && !panel.hidden) return shut();
    button.setAttribute("aria-expanded", "true");
    if (panel) { panel.hidden = false; return panel.querySelector("iframe")?.focus(); }
    panel = document.createElement("section");
    panel.id = "helper";
    panel.setAttribute("aria-label", "Ask for help");
    panel.innerHTML = `<button type="button" aria-label="Close">&times;</button><iframe title="Help assistant" src="${home}/" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"></iframe>`;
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
  addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = `#helper-open,#helper{position:fixed;right:max(16px,env(safe-area-inset-right));z-index:45;border:1px solid var(--line);background:var(--panel);color:var(--text);box-shadow:0 8px 30px rgb(0 0 0/.25)}
#helper-open{bottom:calc(16px + env(safe-area-inset-bottom));width:auto;min-height:44px;margin:0;padding:0 18px;border-radius:99px;font:600 14px/1 system-ui,sans-serif;cursor:pointer}#helper-open:hover{border-color:var(--accent-text)}
#helper-open:focus-visible,#helper button:focus-visible{outline:2px solid var(--accent-text);outline-offset:2px}
#helper{bottom:calc(72px + env(safe-area-inset-bottom));width:min(24rem,calc(100vw - 32px));height:min(36rem,calc(100dvh - 100px));border-radius:20px;overflow:hidden}#helper[hidden]{display:none}
#helper iframe{display:block;width:100%;height:100%;border:0}#helper p{margin:0;padding:56px 20px 20px;font:15px/1.5 system-ui,sans-serif}#helper a{color:var(--accent-text)}
#helper>button{position:absolute;top:8px;right:8px;width:44px;height:44px;min-height:0;margin:0;padding:0;border:0;border-radius:99px;background:none;color:inherit;font:26px/1 system-ui,sans-serif;cursor:pointer}@media print{#helper-open,#helper{display:none}}`;
    button = document.createElement("button");
    button.type = "button"; button.id = "helper-open"; button.textContent = "Ask for help";
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", open);
    document.head.append(style);
    document.body.append(button);
  });
})();
