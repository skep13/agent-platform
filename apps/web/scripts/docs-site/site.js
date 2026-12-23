"use strict";
(() => {
  const COPIED_MS = 2000;
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  document.documentElement.classList.add("js");

  const menu = document.getElementById("menu");
  const menuButton = document.getElementById("menu-button");
  menuButton.hidden = false;
  menuButton.addEventListener("click", () => {
    const open = menu.classList.toggle("open");
    menuButton.setAttribute("aria-expanded", String(open));
  });

  const input = document.getElementById("search");
  const results = document.getElementById("results");
  const status = document.getElementById("search-status");
  input.parentElement.hidden = false;

  const show = () => {
    const query = input.value.trim();
    const found = globalThis.findInDocs(globalThis.SEARCH_INDEX, query);
    results.replaceChildren(
      ...found.map((entry) => {
        const link = make("a");
        link.href = entry.href;
        link.append(make("strong", entry.heading ? `${entry.page}: ${entry.heading}` : entry.page), make("span", entry.snippet));
        const item = make("li");
        item.append(link);
        return item;
      }),
    );
    results.hidden = !found.length;
    status.textContent = query ? `${found.length} ${found.length === 1 ? "result" : "results"}` : "";
  };
  const clear = () => {
    input.value = "";
    show();
  };

  input.addEventListener("input", show);
  results.addEventListener("click", (event) => {
    if (event.target.closest("a")) clear();
  });

  const move = (step) => {
    const stops = [input, ...results.querySelectorAll("a")];
    const next = stops[stops.indexOf(document.activeElement) + step];
    if (next) next.focus();
  };

  document.addEventListener("keydown", (event) => {
    const inSearch = document.activeElement === input || results.contains(document.activeElement);
    if (event.key === "/" && !inSearch && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      input.focus();
      return;
    }
    if (!inSearch) return;
    if (event.key === "Escape") {
      clear();
      input.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" && document.activeElement === input) {
      results.querySelector("a")?.click();
    }
  });

  const copyBySelection = (code) => {
    const selection = getSelection();
    const range = document.createRange();
    range.selectNodeContents(code);
    selection.removeAllRanges();
    selection.addRange(range);
    return document.execCommand("copy");
  };

  for (const pre of document.querySelectorAll("pre")) {
    const block = make("div", "", "code");
    const button = make("button", "Copy", "copy");
    button.type = "button";
    button.addEventListener("click", async () => {
      let copied = true;
      try {
        await navigator.clipboard.writeText(pre.textContent);
      } catch {
        copied = copyBySelection(pre);
      }
      button.textContent = copied ? "Copied" : "Select and copy";
      setTimeout(() => (button.textContent = "Copy"), COPIED_MS);
    });
    pre.before(block);
    block.append(button, pre);
  }
})();
