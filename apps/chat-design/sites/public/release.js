// The release animation: snow lands as Oriel's bird, then models of every size build Annex's mark together.
// Loaded at the top of each page, so it covers the page before it shows. Plays once per visitor from OUT onwards:
//   <script src="./release.js" data-show="both|oriel|annex"></script>
// [data-release] buttons play it again. "?release" plays it before OUT, and "?release=3.5" holds it at 3.5 seconds.
(() => {
  const VERSION = "0.1.0", OUT = Date.parse("2026-12-24T23:59:00Z"), KEY = "release";
  const root = document.documentElement;
  const show = document.currentScript?.dataset.show ?? "both";
  const asked = new URLSearchParams(location.search).get("release");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const out = Date.now() >= OUT;
  if (out || asked !== null) root.classList.add("released");

  // ---- who sees it
  // Remembered only if the visitor accepted saved choices (choices.js). Otherwise it plays again on their next
  // visit, but not on a refresh, going back, a link to part of a page, or moving between our own pages.
  const accepted = () => /(?:^|; )ar_choices=yes/.test(document.cookie);
  const seen = () => { try { return localStorage.getItem(KEY) === VERSION; } catch { return false; } };
  const remember = () => { if (accepted()) try { localStorage.setItem(KEY, VERSION); } catch { /* storage is blocked */ } };
  const site = (host) => host.split(".").slice(-2).join(".");
  const fromUs = () => { try { return site(new URL(document.referrer).hostname) === site(location.hostname); } catch { return false; } };
  const arrived = () => performance.getEntriesByType("navigation")[0]?.type === "navigate" && !location.hash && !fromUs();

  // ---- the pictures
  const BIRD = [
    "........###...", ".......#####..", ".......##b####", ".......#####..", "..##..#tttt#..", "..####ttttt#..",
    "...###tttttt..", "....##tttttt..", ".....##tttt...", ".......#..#...", ".....########.",
  ];
  const bird = BIRD.flatMap((row, y) => [...row].map((c, x) => ({ x, y, c }))).filter((p) => p.c !== ".");
  // Annex's mark in cells: the project (8 by 8) and its corner (4 by 4).
  const mark = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (!(y === 0 && x === 7)) mark.push({ x, y: y + 3, c: "t" });
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) mark.push({ x: x + 7, y: y - 0.2, c: "#", corner: true });
  // Members' models, smallest first: where each sits, its size in cells, and how many of the cells it makes.
  const models = [
    { name: "4B", x: -1.35, y: 0.62, size: 0.9, cells: 7 },
    { name: "12B", x: -1.5, y: -0.45, size: 1.4, cells: 11 },
    { name: "27B", x: 1.45, y: 0.72, size: 2, cells: 15 },
    { name: "70B", x: -0.62, y: -1.12, size: 2.7, cells: 20 },
    { name: "120B", x: 1.35, y: -0.5, size: 3.5, cells: 26 },
  ];
  const noise = (n) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
  {
    // Each model fills the cells nearest to it, so its part of the project is one piece.
    const left = [...mark];
    for (const m of models) {
      const d = (p) => Math.hypot((p.x - 5) / 5 - m.x, (p.y - 5) / 5 - m.y);
      left.sort((a, b) => d(a) - d(b));
      left.splice(0, m.cells).forEach((p, i) => { p.by = m; p.i = i / m.cells; });
    }
  }

  const clamp = (v) => Math.min(1, Math.max(0, v));
  const ease = (v) => 1 - (1 - clamp(v)) ** 3;
  const both = (v) => { v = clamp(v); return v * v * (3 - 2 * v); };
  const back = (v) => { v = clamp(v) - 1; return 1 + 2.2 * v ** 3 + 1.2 * v ** 2; };
  const mix = (a, b, v) => a + (b - a) * v;

  // ---- the order of things, in seconds
  const ORIEL = 3.7, ANNEX = 5.9;
  const acts = show === "oriel" ? { oriel: 0 } : show === "annex" ? { annex: 0 } : { oriel: 0, annex: ORIEL, end: ORIEL + ANNEX };
  const LENGTH = show === "oriel" ? ORIEL + 0.9 : show === "annex" ? ANNEX + 0.9 : ORIEL + ANNEX + 2.6;
  const LEAVE = 0.7;
  const lines = [];
  if ("oriel" in acts) lines.push([1.5, show === "both" ? ORIEL - 0.3 : Infinity, "Oriel", "Your own AI agent, on your own machines."]);
  if ("annex" in acts) lines.push(
    [acts.annex + 0.5, acts.annex + 2.2, "", "Many models work on one project."],
    [acts.annex + 2.3, acts.annex + 3.8, "", "Bigger ones help the smaller ones."],
    [acts.annex + 4.1, show === "both" ? acts.end - 0.2 : Infinity, "Annex", "Many models. One project."]);
  if ("end" in acts) lines.push([acts.end + 0.2, Infinity, "Out now", `Oriel and Annex ${VERSION}. Free and open source.`]);

  const css = `
.release-intro{position:fixed;inset:0;z-index:100;overflow:hidden;color:var(--ri-text);font-family:Inter,system-ui,sans-serif}
.release-intro canvas{position:absolute;inset:0;width:100%;height:100%}
.release-intro .words{position:absolute;left:0;right:0;top:66%;padding:0 24px;text-align:center}
.release-intro .words b{display:block;font:600 clamp(2.4rem,7vw,4.4rem)/1.05 "Fraunces Variable",Georgia,serif;letter-spacing:-.035em}
.release-intro .words span{display:block;margin-top:.7rem;font-size:clamp(1.05rem,2.4vw,1.35rem);line-height:1.45;color:var(--ri-muted)}
.release-intro button{position:absolute;right:max(16px,env(safe-area-inset-right));bottom:calc(16px + env(safe-area-inset-bottom));min-height:44px;padding:0 20px;border:1px solid var(--ri-muted);border-radius:99px;background:var(--ri-bg);color:var(--ri-text);font:600 15px/1 Inter,system-ui,sans-serif;cursor:pointer}
.release-intro button:focus-visible{outline:2px solid var(--ri-accent);outline-offset:3px}
html.release-on,html.release-on body{overflow:hidden!important}`;

  let playing;
  const play = (hold) => {
    if (playing) return;
    const light = matchMedia("(prefers-color-scheme: light)").matches;
    const colour = light
      ? { bg: "#f5f4f1", text: "#17181b", muted: "#5c6069", line: "#cfccc4", accent: "#0f857d" }
      : { bg: "#09090a", text: "#e4e4e4", muted: "#9a9ca1", line: "#34363b", accent: "#14a39a" };
    const box = document.createElement("div");
    box.className = "release-intro";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "Release animation");
    for (const [k, v] of Object.entries(colour)) box.style.setProperty(`--ri-${k}`, v);
    box.innerHTML = `<style>${css}</style><canvas aria-hidden="true"></canvas><div class="words"><b></b><span></span></div><button type="button">Skip</button>`;
    const canvas = box.querySelector("canvas"), g = canvas.getContext("2d");
    const [words, title, text, skip] = [".words", "b", "span", "button"].map((s) => box.querySelector(s));
    const returnTo = document.activeElement;
    playing = box;
    root.classList.add("release-on");
    root.append(box);
    const quiet = () => { if (document.body) document.body.inert = true; };
    quiet();
    document.addEventListener("DOMContentLoaded", quiet);

    let w, h, cell;
    const fit = () => {
      const r = Math.min(devicePixelRatio || 1, 2);
      w = innerWidth; h = innerHeight;
      canvas.width = w * r; canvas.height = h * r;
      g.setTransform(r, 0, 0, r, 0, 0);
      cell = Math.min(w / 26, h / 30, 22);
    };
    const square = (x, y, s, fill) => { g.fillStyle = fill; g.fillRect(Math.round(x), Math.round(y), Math.ceil(s), Math.ceil(s)); };
    const rounded = (x, y, s, r, fill, stroke) => {
      g.beginPath(); g.roundRect(x, y, s, s, r);
      if (fill) { g.fillStyle = fill; g.fill(); }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.stroke(); }
    };
    const ink = (c) => (c === "t" ? colour.accent : c === "b" ? colour.bg : colour.text);

    const snow = (t) => {
      for (let i = 0; i < 46; i++) {
        const s = 2 + Math.floor(noise(i) * 3), y = ((noise(i + 50) + t * (0.03 + noise(i + 90) * 0.05)) % 1) * (h + 20) - 10;
        g.globalAlpha = 0.18 + noise(i + 20) * 0.3;
        square(noise(i + 70) * w + Math.sin(t * 0.8 + i) * 10, y, s, i % 6 ? colour.text : colour.accent);
      }
      g.globalAlpha = 1;
    };

    const placeOf = (m) => {
      const reach = cell * 7.4;
      return [w / 2 + Math.max(-w / 2 + cell * 2.6, Math.min(w / 2 - cell * 2.6, m.x * reach)), h * 0.36 + m.y * reach];
    };

    // Oriel: every pixel of the bird drifts down like the snow, the lowest first. `go` sends them on to the models.
    const oriel = (t, x0, y0, c, go = 0) => {
      const hop = Math.abs(Math.sin(clamp((t - 2.5) / 0.5) * Math.PI * 2)) * c * 0.55;
      const blink = t > 2.2 && t < 2.32;
      bird.forEach((p, i) => {
        const land = ease((t - 0.1 - (10 - p.y) * 0.08 - noise(i) * 0.35) / 1.1);
        if (land <= 0) return;
        let x = x0 + p.x * c + (1 - land) * Math.sin(t * 3 + i) * c * 2;
        let y = y0 + p.y * c - (1 - land) * (h * 0.55 + noise(i + 9) * h * 0.2) - (p.y < 10 ? hop : 0);
        let s = c;
        const off = both((go - noise(i + 31) * 0.35) / 0.65);
        if (off > 0) {
          const [mx, my] = placeOf(models[i % models.length]);
          x = mix(x, mx, off); y = mix(y, my, off); s = c * (1 - off * 0.75);
          g.globalAlpha = 1 - off ** 4;
        }
        square(x, y, s, ink(p.c === "b" && blink ? "#" : p.c));
        g.globalAlpha = 1;
      });
    };

    const annexMark = (x0, y0, c, solid) => {
      g.globalAlpha = solid;
      rounded(x0, y0 + 3 * c, 8 * c, c * 1.1, colour.accent);
      rounded(x0 + 7 * c - c * 0.35, y0 - 0.2 * c - c * 0.35, 4.7 * c, c * 1.1, colour.bg);
      rounded(x0 + 7 * c, y0 - 0.2 * c, 4 * c, c * 0.8, colour.text);
      g.globalAlpha = 1;
    };

    const annex = (t, x0, y0, c) => {
      const gone = both((t - 3.7) / 0.5), solid = both((t - 3.75) / 0.35);
      const small = models[0], big = models.at(-1);
      const help = clamp((t - 2.4) / 1);                 // the biggest helps the smallest finish its part
      // the project, waiting to be made
      g.globalAlpha = both(t / 0.4) * (1 - solid);
      g.setLineDash([4, 5]);
      rounded(x0 - 3, y0 + 3 * c - 3, 8 * c + 6, c, null, colour.muted);
      g.setLineDash([]);
      g.globalAlpha = 1;
      if (help > 0 && help < 1) {
        const [ax, ay] = placeOf(big), [bx, by] = placeOf(small);
        g.strokeStyle = colour.text; g.lineWidth = 2; g.setLineDash([3, 7]); g.lineDashOffset = -t * 60;
        g.globalAlpha = Math.sin(help * Math.PI);
        g.beginPath(); g.moveTo(ax, ay); g.quadraticCurveTo(w / 2, y0 + 17 * c, bx, by); g.stroke();
        g.setLineDash([]); g.globalAlpha = 1;
      }
      if (solid < 1) for (const [n, p] of mark.entries()) {
        const fly = ease((t - 0.7 - p.i * 1.5 - noise(n) * 0.12) / 0.55);
        if (fly <= 0) continue;
        const [mx, my] = placeOf(p.by), x = mix(mx, x0 + p.x * c, fly), y = mix(my, y0 + p.y * c, fly), s = c * mix(0.5, 1, fly);
        // The smallest model's pieces stay unfinished until it has been helped.
        if (p.by === small && help < 0.45 + p.i * 0.4) rounded(x + 1.5, y + 1.5, s - 3, 1, null, colour.muted);
        else square(x, y, s, ink(p.c));
      }
      if (solid > 0) annexMark(x0, y0, c, solid);
      g.textAlign = "center"; g.textBaseline = "top";
      g.font = `500 ${Math.max(12, Math.min(15, cell))}px "JetBrains Mono Variable", ui-monospace, monospace`;
      models.forEach((m, i) => {
        const pop = back((t - i * 0.07) / 0.45) * (1 - gone);
        if (pop <= 0.01) return;
        const [mx, my] = placeOf(m), x = mix(mx, x0 + 5 * c, gone), y = mix(my, y0 + 5 * c, gone);
        const helped = m === small && help > 0.4 ? 1 + 0.35 * Math.sin(clamp((help - 0.4) / 0.6) * Math.PI) : 1;
        const s = m.size * cell * pop * helped * (1 + 0.03 * Math.sin(t * 6 + i));
        rounded(x - s / 2, y - s / 2, s, s * 0.2, m === small || m === big ? colour.text : colour.accent);
        g.globalAlpha = clamp(pop) * (1 - gone); g.fillStyle = colour.muted;
        g.fillText(m.name, x, y + s / 2 + 7);
        g.globalAlpha = 1;
      });
    };

    let line = -1;
    const draw = (t) => {
      g.globalAlpha = 1;
      g.fillStyle = colour.bg; g.fillRect(0, 0, w, h);
      snow(t);
      const c = cell, top = h * 0.36 - 5.5 * c;
      if ("end" in acts && t >= acts.end) {              // both, side by side
        const v = back((t - acts.end) / 0.5), k = c * 0.72, y = h * 0.36 - 5.5 * k;
        g.save(); g.translate(0, (1 - v) * c);
        g.globalAlpha = clamp(v);
        oriel(9, w / 2 - 15 * k, y, k);
        annexMark(w / 2 + 4 * k, y, k, clamp(v));
        g.restore();
      } else if ("annex" in acts && t >= acts.annex) annex(t - acts.annex, w / 2 - 5.5 * c, top, c);
      else oriel(t, w / 2 - 7 * c, top, c, show === "both" ? clamp((t - (ORIEL - 0.7)) / 0.7) : 0);

      const now = lines.findIndex(([a, b]) => t >= a && t < b);
      if (now !== line) { line = now; if (now >= 0) { title.textContent = lines[now][2]; text.textContent = lines[now][3]; } }
      const [a, b] = lines[now] ?? [0, 0];
      const on = now < 0 ? 0 : Math.min(ease((t - a) / 0.35), clamp((b - t) / 0.2));
      words.style.opacity = on;
      words.style.transform = `translateY(${(1 - on) * 10}px)`;
      // It leaves in blocks, like snow melting, and the page is behind it.
      const leave = (t - LENGTH) / LEAVE;
      if (leave > 0) {
        const s = Math.max(24, w / 26);
        for (let y = 0, n = 0; y < h; y += s) for (let x = 0; x < w; x += s, n++) if (noise(n) * 0.75 + (y / h) * 0.25 < leave) g.clearRect(x, y, s + 1, s + 1);
        words.style.opacity = 1 - clamp(leave * 2);
        skip.style.opacity = 1 - clamp(leave * 3);
      }
    };

    let t = hold ?? 0, last, frame;
    const finish = () => {
      cancelAnimationFrame(frame);
      removeEventListener("resize", resized);
      removeEventListener("keydown", key, true);
      document.removeEventListener("DOMContentLoaded", quiet);
      root.classList.remove("release-on");
      document.body.inert = false;
      box.remove();
      playing = undefined;
      returnTo?.focus?.({ preventScroll: true });
      remember();
      dispatchEvent(new Event("release-over"));
    };
    const step = (at) => {
      // A tab in the background doesn't move it on, so nobody misses it.
      if (hold === undefined) t += Math.min(0.05, (at - (last ?? at)) / 1000);
      last = at;
      draw(t);
      if (t >= LENGTH + LEAVE) finish(); else if (hold === undefined) frame = requestAnimationFrame(step);
    };
    const leave = () => { if (hold !== undefined) return finish(); t = Math.max(t, LENGTH); };
    const resized = () => { fit(); draw(t); };
    const key = (e) => {
      if (e.key === "Escape") { e.preventDefault(); leave(); }
      if (e.key === "Tab") { e.preventDefault(); skip.focus(); }
    };
    skip.addEventListener("click", leave);
    addEventListener("resize", resized);
    addEventListener("keydown", key, true);
    fit(); draw(t);
    if (hold === undefined) frame = requestAnimationFrame(step);
    else { skip.textContent = "Close"; document.fonts?.ready.then(() => playing === box && draw(t)); }
    skip.focus({ preventScroll: true });
  };

  document.addEventListener("click", (e) => { if (e.target.closest?.("[data-release]")) play(calm.matches ? LENGTH - 0.1 : undefined); });
  addEventListener("pagehide", () => { if (root.classList.contains("release-seen")) remember(); });
  addEventListener("release-over", () => root.classList.add("release-seen"));
  if (asked !== null) play(asked ? Number(asked) || 0 : undefined);
  else if (out && !calm.matches && !seen() && arrived()) play();
})();
