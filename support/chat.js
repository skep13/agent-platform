// The conversation lives in this page only. Closing it forgets everything.
const page = new URLSearchParams(location.search).get("page");
const $ = (id) => document.getElementById(id);
const log = $("log"), form = $("form"), box = $("q"), send = $("send"), history = [];
const OPEN = /(https:\/\/[^\s<>()"'`]*[^\s<>()"'`.,;:!?*]|support@roomofais\.xyz)|`([^`]+)`|\*\*([^*]+)\*\*/;
const ours = (url) => /^https:\/\/((www|network|status|room)\.)?roomofais\.xyz(\/|$)/.test(url) || /^https:\/\/github\.com\/skep13\/agent-platform(\/|$)/.test(url);

const make = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
/** Text with links, code and bold. Everything is set as text, so nothing in an answer can become part of the page. */
function inline(into, text) {
  for (let m; (m = OPEN.exec(text)); text = text.slice(m.index + m[0].length)) {
    into.append(text.slice(0, m.index));
    if (m[1]?.includes("@") || (m[1] && ours(m[1]))) {
      const a = make("a", m[1]);
      a.href = m[1].includes("@") && !m[1].includes("/") ? `mailto:${m[1]}` : m[1];
      a.target = "_blank"; a.rel = "noopener";
      into.append(a);
    } else into.append(m[2] ? make("code", m[2]) : m[3] ? make("b", m[3]) : m[0]);
  }
  into.append(text);
  return into;
}
function draw(into, text) {
  into.textContent = "";
  let list, code;
  for (const line of text.replace(/\[([^\]]+)\]\((https:[^)\s]+)\)/g, "$1 ($2)").split("\n")) {
    if (line.trim().startsWith("```")) { if (code) code = null; else { const pre = make("pre"); pre.tabIndex = 0; code = make("code"); pre.append(code); into.append(pre); } list = null; continue; }
    if (code) { code.append(line + "\n"); continue; }
    const item = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)/.exec(line);
    if (item) {
      const tag = item[1] ? "UL" : "OL";
      if (list?.tagName !== tag) { list = make(tag); if (item[2]) list.start = +item[2]; into.append(list); }
      list.append(inline(make("li"), item[3]));
    } else if (line.trim()) { list = null; into.append(inline(make("p"), line)); }
  }
}
const down = () => { log.scrollTop = log.scrollHeight; };

async function ask(question) {
  question = question.trim();
  if (!question || send.disabled) return;
  send.disabled = true; box.value = ""; size();
  log.append(make("div", question, "me"));
  const reply = make("div", "Thinking. The first words take about 10 seconds…", "it wait");
  log.append(reply); down();
  let text = "", finished = false;
  const fail = (why) => { finished = true; reply.className = "it bad"; draw(reply, why); $("say").textContent = why; };
  try {
    const r = await fetch("/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q: question, page, history: history.slice(-3) }) });
    if (!r.ok) fail((await r.json()).error);
    else {
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      for (let left = "", part; !(part = await reader.read()).done;) {
        const events = (left + part.value).split("\n\n");
        left = events.pop();
        for (const e of events) {
          const d = JSON.parse(e.slice(6));
          const near = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
          if (d.waiting) reply.textContent = "You're in line. Someone else is asking, or I'm just starting up…";
          if (d.started) reply.textContent = "Thinking. The first words take about 10 seconds…";
          if (d.text) { text += d.text; reply.className = "it"; draw(reply, text); }
          if (d.error) fail(d.error);
          if (d.done) { finished = true; history.push({ q: d.q, a: d.a, s: d.s }); $("say").textContent = d.a; }
          if (near) down();
        }
      }
    }
  } catch { /* said below */ }
  if (!finished) fail("I couldn't finish that. Try again, or email support@roomofais.xyz.");
  send.disabled = false;
  if (matchMedia("(hover: hover)").matches) box.focus();
}
const size = () => { box.style.height = "auto"; box.style.height = `${box.scrollHeight + 2}px`; };
box.addEventListener("input", size);
box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(box.value); } });
form.addEventListener("submit", (e) => { e.preventDefault(); ask(box.value); });
$("hello").addEventListener("click", (e) => { if (e.target.tagName === "BUTTON") ask(e.target.textContent); });
if (parent !== window) {
  document.body.className = "inside";
  parent.postMessage("helper-ready", "*");
  addEventListener("keydown", (e) => { if (e.key === "Escape") parent.postMessage("helper-close", "*"); });
}
if (matchMedia("(hover: hover)").matches) box.focus();
