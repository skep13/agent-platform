// Turns the snow theme on or off. By itself it snows from December to February; the switch on each page
// overrides that, and the choice stays in this browser if the visitor allows it (brand/choices). Runs as a plain script and as a module.
(() => {
  const root = document.documentElement;
  let chosen = null;
  try { chosen = localStorage.getItem("snow"); } catch { /* storage can be blocked: then it follows the season */ }
  const winter = [11, 0, 1].includes(new Date().getMonth());
  const show = (on) => {
    root.classList.toggle("snow", on);
    for (const b of document.querySelectorAll("[data-snow]")) b.setAttribute("aria-pressed", String(on));
    dispatchEvent(new Event("snow"));
  };
  window.setSnow = (on) => {
    if (window.mayKeep?.() !== false) try { localStorage.setItem("snow", on ? "on" : "off"); } catch { /* for this visit only, then */ }
    show(on);
  };
  show(chosen ? chosen === "on" : winter);
  addEventListener("storage", (e) => { if (e.key === "snow" && e.newValue) show(e.newValue === "on"); });
  // Buttons written in plain HTML: <button data-snow>
  document.addEventListener("DOMContentLoaded", () => show(root.classList.contains("snow")));
  document.addEventListener("click", (e) => { if (e.target.closest?.("[data-snow]")) window.setSnow(!root.classList.contains("snow")); });
})();
