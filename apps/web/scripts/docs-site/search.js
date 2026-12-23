"use strict";
(() => {
  const HEADING_WEIGHT = 10;
  const PAGE_WEIGHT = 3;
  const MOST = 30;
  const BEFORE = 40;
  const AFTER = 100;

  const snippet = (text, term) => {
    const found = text.toLowerCase().indexOf(term);
    const from = Math.max(0, found - BEFORE);
    return `${from ? "..." : ""}${text.slice(from, from + BEFORE + AFTER)}${from + BEFORE + AFTER < text.length ? "..." : ""}`;
  };

  globalThis.findInDocs = (entries, query) => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const found = [];
    for (const entry of entries) {
      const heading = entry.heading.toLowerCase();
      const page = entry.page.toLowerCase();
      const text = entry.text.toLowerCase();
      let score = 0;
      const hasAll = terms.every((term) => {
        const weight = heading.includes(term) ? HEADING_WEIGHT : page.includes(term) ? PAGE_WEIGHT : text.includes(term) ? 1 : 0;
        score += weight;
        return weight > 0;
      });
      if (hasAll) found.push({ ...entry, score, snippet: snippet(entry.text, terms[0]) });
    }
    return found.sort((a, b) => b.score - a.score).slice(0, MOST);
  };
})();
