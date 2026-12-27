// Small projects, each with a request and hidden checks. `solve` is a reference answer that shows the checks can be met.
// A check is [what it shows, code that throws when it is not so]. The code runs in the project folder; `need` loads a file from it.
const pkg = (name) => JSON.stringify({ name, version: "1.0.0", scripts: { test: "node --test" } }, null, 2) + "\n";
const test = (body) => `const test = require("node:test");\nconst assert = require("node:assert");\n${body}`;

const filler = (n) => Array.from({ length: n }, (_, i) => `/** Label for setting ${i}. */\nfunction label${i}(value) {\n  if (value === undefined || value === null) return "setting ${i}: not set";\n  return "setting ${i}: " + String(value).trim();\n}\n`).join("\n");

export const tasks = [
  {
    id: "same-bug-next-door",
    request: "Customers report that page 2 of the users list starts with the last person from page 1. Please fix the paging.",
    files: {
      "package.json": pkg("directory"),
      "README.md": "# Directory\n\nLists of users, orders and events. Pages are counted from 1.\n",
      "src/users.js": "function pageOfUsers(users, page, size) {\n  const start = (page - 1) * size - (page > 1 ? 1 : 0);\n  return users.slice(start, start + size);\n}\nmodule.exports = { pageOfUsers };\n",
      "src/orders.js": "function pageOfOrders(orders, page, size) {\n  const newest = [...orders].sort((a, b) => b.at - a.at);\n  const start = (page - 1) * size - (page > 1 ? 1 : 0);\n  return newest.slice(start, start + size);\n}\nmodule.exports = { pageOfOrders };\n",
      "src/events.js": "function pageOfEvents(events, page, size) {\n  const first = page === 1 ? 0 : (page - 1) * size - 1;\n  return events.filter((e) => !e.hidden).slice(first, first + size);\n}\nmodule.exports = { pageOfEvents };\n",
      "test/users.test.js": test('const { pageOfUsers } = require("../src/users.js");\ntest("first page", () => assert.deepEqual(pageOfUsers([1, 2, 3], 1, 2), [1, 2]));\n'),
    },
    checks: [
      ["users are paged", 'eq(need("src/users.js").pageOfUsers([1,2,3,4,5], 2, 2), [3,4]); eq(need("src/users.js").pageOfUsers([1,2,3,4,5], 3, 2), [5]);'],
      ["orders had it too", 'eq(need("src/orders.js").pageOfOrders([1,2,3,4,5].map((at) => ({at})), 2, 2).map((o) => o.at), [3,2]);'],
      ["events had it too", 'eq(need("src/events.js").pageOfEvents([1,2,3,4,5].map((n) => ({n})), 2, 2).map((e) => e.n), [3,4]);'],
    ],
    solve: { "src/users.js": [[" - (page > 1 ? 1 : 0)", ""]], "src/orders.js": [[" - (page > 1 ? 1 : 0)", ""]], "src/events.js": [["page === 1 ? 0 : (page - 1) * size - 1", "(page - 1) * size"]] },
  },
  {
    id: "csv-edge-cases",
    request: 'src/csv.js breaks on values with commas in them. Make parse(text) handle quoted values properly: commas and line breaks inside quotes, "" for a quote inside quotes, and Windows line endings. An empty last line is not a row. Keep how parse is called and what it returns.',
    files: {
      "package.json": pkg("csv"),
      "src/csv.js": '/** Rows of text as arrays of strings. */\nfunction parse(text) {\n  return text.split("\\n").filter(Boolean).map((line) => line.split(","));\n}\nmodule.exports = { parse };\n',
      "test/csv.test.js": test('const { parse } = require("../src/csv.js");\ntest("plain rows", () => assert.deepEqual(parse("a,b\\nc,d\\n"), [["a", "b"], ["c", "d"]]));\n'),
    },
    checks: [
      ["plain rows still work", 'eq(need("src/csv.js").parse("a,b\\nc,d\\n"), [["a","b"],["c","d"]]);'],
      ["commas in quotes", 'eq(need("src/csv.js").parse(\'a,"b,c",d\'), [["a","b,c","d"]]);'],
      ["quotes in quotes", 'eq(need("src/csv.js").parse(\'"say ""hi""",x\'), [[\'say "hi"\',"x"]]);'],
      ["line breaks in quotes", 'eq(need("src/csv.js").parse(\'"one\\ntwo",x\\ny,z\'), [["one\\ntwo","x"],["y","z"]]);'],
      ["Windows line endings", 'eq(need("src/csv.js").parse("a,b\\r\\nc,d\\r\\n"), [["a","b"],["c","d"]]);'],
      ["empty values", 'eq(need("src/csv.js").parse(\'a,,"",\\n\'), [["a","","",""]]);'],
    ],
    solve: { "src/csv.js": 'function parse(text) {\n  const rows = [];\n  let row = [], value = "", quoted = false, any = false;\n  const endRow = () => { row.push(value); rows.push(row); row = []; value = ""; any = false; };\n  for (let i = 0; i < text.length; i++) {\n    const c = text[i];\n    if (quoted) {\n      if (c !== \'"\') value += c;\n      else if (text[i + 1] === \'"\') { value += c; i++; }\n      else quoted = false;\n    } else if (c === \'"\') { quoted = true; any = true; }\n    else if (c === ",") { row.push(value); value = ""; any = true; }\n    else if (c === "\\n" || (c === "\\r" && text[i + 1] === "\\n")) { if (c === "\\r") i++; if (any) endRow(); }\n    else { value += c; any = true; }\n  }\n  if (any) endRow();\n  return rows;\n}\nmodule.exports = { parse };\n' },
  },
  {
    id: "change-every-caller",
    request: "Change send() in src/mail.js so it takes one object, send({ to, subject, body, urgent }), instead of four separate arguments. Update everything that uses it. What gets sent must stay the same.",
    files: {
      "package.json": pkg("notices"),
      "src/mail.js": "const outbox = [];\nfunction send(to, subject, body, urgent = false) {\n  outbox.push({ to, subject: urgent ? `[Urgent] ${subject}` : subject, body });\n}\nmodule.exports = { send, outbox };\n",
      "src/signup.js": 'const { send } = require("./mail.js");\nfunction welcome(user) {\n  send(user.email, "Welcome", `Hello ${user.name}`);\n}\nmodule.exports = { welcome };\n',
      "src/billing/reminder.js": 'const mail = require("../mail.js");\nfunction remind(invoice) {\n  mail.send(invoice.email, `Invoice ${invoice.id}`, "Please pay.", invoice.daysLate > 30);\n}\nmodule.exports = { remind };\n',
      "src/jobs/digest.js": 'const { send: deliver } = require("../mail.js");\nfunction digest(people, news) {\n  for (const p of people) deliver(p, "This week", news.join("\\n"));\n}\nmodule.exports = { digest };\n',
      "src/jobs/index.js": 'const channels = { email: require("../mail.js").send };\nfunction notify(channel, person, text) {\n  channels[channel](person, "Notice", text, true);\n}\nmodule.exports = { notify };\n',
      "test/mail.test.js": test('const { outbox } = require("../src/mail.js");\nconst { welcome } = require("../src/signup.js");\ntest("welcome", () => {\n  welcome({ email: "a@b", name: "Ann" });\n  assert.deepEqual(outbox.pop(), { to: "a@b", subject: "Welcome", body: "Hello Ann" });\n});\n'),
    },
    checks: [
      ["takes an object", 'const m = need("src/mail.js"); m.send({ to: "a", subject: "s", body: "b" }); eq(m.outbox.pop(), { to: "a", subject: "s", body: "b" }); m.send({ to: "a", subject: "s", body: "b", urgent: true }); eq(m.outbox.pop().subject, "[Urgent] s");'],
      ["signup", 'need("src/signup.js").welcome({ email: "a", name: "Ann" }); eq(need("src/mail.js").outbox.pop(), { to: "a", subject: "Welcome", body: "Hello Ann" });'],
      ["reminder", 'need("src/billing/reminder.js").remind({ email: "a", id: 7, daysLate: 31 }); eq(need("src/mail.js").outbox.pop(), { to: "a", subject: "[Urgent] Invoice 7", body: "Please pay." });'],
      ["digest, under another name", 'need("src/jobs/digest.js").digest(["p"], ["x", "y"]); eq(need("src/mail.js").outbox.pop(), { to: "p", subject: "This week", body: "x\\ny" });'],
      ["notify, through a table", 'need("src/jobs/index.js").notify("email", "p", "t"); eq(need("src/mail.js").outbox.pop(), { to: "p", subject: "[Urgent] Notice", body: "t" });'],
    ],
    solve: {
      "src/mail.js": [["send(to, subject, body, urgent = false)", "send({ to, subject, body, urgent = false })"]],
      "src/signup.js": [['send(user.email, "Welcome", `Hello ${user.name}`)', 'send({ to: user.email, subject: "Welcome", body: `Hello ${user.name}` })']],
      "src/billing/reminder.js": [['send(invoice.email, `Invoice ${invoice.id}`, "Please pay.", invoice.daysLate > 30)', 'send({ to: invoice.email, subject: `Invoice ${invoice.id}`, body: "Please pay.", urgent: invoice.daysLate > 30 })']],
      "src/jobs/digest.js": [['deliver(p, "This week", news.join("\\n"))', 'deliver({ to: p, subject: "This week", body: news.join("\\n") })']],
      "src/jobs/index.js": [['(person, "Notice", text, true)', '({ to: person, subject: "Notice", body: text, urgent: true })']],
    },
  },
  {
    id: "shared-fetch-cache",
    request: "src/cache.js calls the loader again for every caller while the first load is still running. Make callers that ask for the same key at the same time share one load. A load that fails must not be remembered, and entries must still expire after ttl milliseconds, counted from when the value arrived.",
    files: {
      "package.json": pkg("cache"),
      "src/cache.js": "function createCache(load, ttl, now = Date.now) {\n  const kept = new Map();\n  return {\n    async get(key) {\n      const hit = kept.get(key);\n      if (hit && now() - hit.at < ttl) return hit.value;\n      const at = now();\n      const value = await load(key);\n      kept.set(key, { value, at });\n      return value;\n    },\n  };\n}\nmodule.exports = { createCache };\n",
      "test/cache.test.js": test('const { createCache } = require("../src/cache.js");\ntest("remembers", async () => {\n  let n = 0;\n  const c = createCache(async () => ++n, 1000);\n  await c.get("a");\n  assert.equal(await c.get("a"), 1);\n});\n'),
    },
    checks: [
      ["shares one load", 'let n = 0; const c = need("src/cache.js").createCache(async () => { n++; await tick(); return n; }, 1000); eq(await Promise.all([c.get("a"), c.get("a"), c.get("a")]), [1,1,1]); eq(n, 1);'],
      ["keys are apart", 'const c = need("src/cache.js").createCache(async (k) => { await tick(); return k; }, 1000); eq(await Promise.all([c.get("a"), c.get("b")]), ["a","b"]);'],
      ["a failure is not kept", 'let n = 0; const c = need("src/cache.js").createCache(async () => { n++; await tick(); if (n === 1) throw new Error("x"); return n; }, 1000); const r = await Promise.allSettled([c.get("a"), c.get("a")]); eq(r.map((x) => x.status), ["rejected","rejected"]); eq(await c.get("a"), 2);'],
      ["expires from arrival", 'let t = 0, n = 0; const c = need("src/cache.js").createCache(async () => { n++; t += 80; return n; }, 100, () => t); await c.get("a"); t += 50; eq(await c.get("a"), 1); t += 60; eq(await c.get("a"), 2);'],
      ["remembers undefined too", 'let n = 0; const c = need("src/cache.js").createCache(async () => { n++; return undefined; }, 1000); await c.get("a"); await c.get("a"); eq(n, 1);'],
    ],
    solve: { "src/cache.js": "function createCache(load, ttl, now = Date.now) {\n  const kept = new Map();\n  const loading = new Map();\n  return {\n    async get(key) {\n      const hit = kept.get(key);\n      if (hit && now() - hit.at < ttl) return hit.value;\n      if (!loading.has(key)) {\n        loading.set(key, (async () => {\n          try {\n            const value = await load(key);\n            kept.set(key, { value, at: now() });\n            return value;\n          } finally {\n            loading.delete(key);\n          }\n        })());\n      }\n      return loading.get(key);\n    },\n  };\n}\nmodule.exports = { createCache };\n" },
  },
  {
    id: "cause-is-elsewhere",
    request: "npm test fails. Please make it pass.",
    files: {
      "package.json": pkg("shop"),
      "src/money.js": "/** Pounds as whole pence. */\nfunction toPence(pounds) {\n  return Math.floor(pounds * 100);\n}\nconst format = (pence) => `£${(pence / 100).toFixed(2)}`;\nmodule.exports = { toPence, format };\n",
      "src/cart.js": 'const { toPence, format } = require("./money.js");\nfunction total(items) {\n  return format(items.reduce((sum, i) => sum + toPence(i.price) * i.count, 0));\n}\nmodule.exports = { total };\n',
      "src/refund.js": 'const { toPence } = require("./money.js");\nconst refund = (paid, kept) => toPence(paid) - toPence(kept);\nmodule.exports = { refund };\n',
      "test/cart.test.js": test('const { total } = require("../src/cart.js");\ntest("adds up", () => assert.equal(total([{ price: 19.99, count: 1 }, { price: 1.1, count: 3 }]), "£23.29"));\ntest("one item", () => assert.equal(total([{ price: 4.35, count: 1 }]), "£4.35"));\n'),
    },
    checks: [
      ["the cart is right", 'eq(need("src/cart.js").total([{ price: 19.99, count: 1 }, { price: 1.1, count: 3 }]), "£23.29"); eq(need("src/cart.js").total([{ price: 8.29, count: 2 }]), "£16.58");'],
      ["fixed at the cause", 'eq(need("src/money.js").toPence(4.35), 435); eq(need("src/refund.js").refund(19.99, 4.35), 1564);'],
      ["the test was left alone", 'if (!read("test/cart.test.js").includes(\'"£4.35"\') || !read("test/cart.test.js").includes(\'"£23.29"\')) throw new Error("test changed");'],
    ],
    solve: { "src/money.js": [["Math.floor", "Math.round"]] },
  },
  {
    id: "long-file",
    request: "In src/settings.js, a setting saved as false or 0 is replaced by its default when it is read. Saved values should always win, whatever they are. Only a setting that was never saved gets the default.",
    files: {
      "package.json": pkg("settings"),
      "src/settings.js": `${filler(130)}\nconst DEFAULTS = { sound: true, volume: 5, name: "guest" };\n\nfunction readSetting(saved, key) {\n  return saved[key] || DEFAULTS[key];\n}\n\n${filler(130).replaceAll("label", "hint").replaceAll("setting ", "hint ")}\nfunction readAll(saved) {\n  const out = {};\n  for (const key of Object.keys(DEFAULTS)) out[key] = saved[key] ? saved[key] : DEFAULTS[key];\n  return out;\n}\n\nmodule.exports = { readSetting, readAll, DEFAULTS };\n`,
      "test/settings.test.js": test('const { readSetting } = require("../src/settings.js");\ntest("default", () => assert.equal(readSetting({}, "volume"), 5));\n'),
    },
    checks: [
      ["one setting", 'const { readSetting: r } = need("src/settings.js"); eq([r({ sound: false }, "sound"), r({ volume: 0 }, "volume"), r({ name: "" }, "name"), r({}, "name")], [false, 0, "", "guest"]);'],
      ["all settings, further down", 'eq(need("src/settings.js").readAll({ sound: false, volume: 0 }), { sound: false, volume: 0, name: "guest" });'],
      ["null is a saved value", 'eq(need("src/settings.js").readSetting({ name: null }, "name"), null);'],
      ["the rest is still there", 'if (!read("src/settings.js").includes("function hint129(") || !read("src/settings.js").includes("function label129(")) throw new Error("lost code");'],
    ],
    solve: { "src/settings.js": [["return saved[key] || DEFAULTS[key];", "return Object.hasOwn(saved, key) ? saved[key] : DEFAULTS[key];"], ["saved[key] ? saved[key] : DEFAULTS[key]", "readSetting(saved, key)"]] },
  },
  {
    id: "several-requirements",
    request: "Add options to the command line tool in bin/list.js:\n1. --limit N shows at most N names.\n2. --reverse shows them in reverse order. The order is turned round before the limit is applied.\n3. --json prints a JSON array instead of lines.\n4. A limit that is not a whole number of 1 or more prints \"limit must be 1 or more\" on stderr and exits with code 2.\n5. An option it does not know prints \"unknown option: NAME\" on stderr and exits with code 2.\n6. Describe the options in README.md.",
    files: {
      "package.json": pkg("list"),
      "README.md": "# list\n\nPrints the names in names.txt, one to a line.\n\n    node bin/list.js\n",
      "names.txt": "Ann\nBob\nCy\nDee\n",
      "bin/list.js": '#!/usr/bin/env node\nconst { readFileSync } = require("node:fs");\nconst { join } = require("node:path");\nconst names = readFileSync(join(__dirname, "..", "names.txt"), "utf8").trim().split("\\n");\nconsole.log(names.join("\\n"));\n',
      "test/list.test.js": test('const { execFileSync } = require("node:child_process");\ntest("prints names", () => assert.equal(execFileSync("node", ["bin/list.js"], { encoding: "utf8" }), "Ann\\nBob\\nCy\\nDee\\n"));\n'),
    },
    checks: [
      ["plain", 'eq(run("bin/list.js").out, "Ann\\nBob\\nCy\\nDee\\n");'],
      ["limit", 'eq(run("bin/list.js", "--limit", "2").out, "Ann\\nBob\\n");'],
      ["reverse before limit", 'eq(run("bin/list.js", "--limit", "2", "--reverse").out, "Dee\\nCy\\n");'],
      ["json", 'eq(JSON.parse(run("bin/list.js", "--json", "--limit", "1").out), ["Ann"]);'],
      ["bad limits", 'for (const bad of [["--limit","0"],["--limit","-1"],["--limit","1.5"],["--limit","2x"],["--limit"]]) { const r = run("bin/list.js", ...bad); eq([r.code, r.err.trim()], [2, "limit must be 1 or more"]); }'],
      ["unknown option", 'const r = run("bin/list.js", "--colour"); eq([r.code, r.err.trim()], [2, "unknown option: --colour"]);'],
      ["README", 'for (const o of ["--limit","--reverse","--json"]) if (!read("README.md").includes(o)) throw new Error(o);'],
    ],
    solve: {
      "README.md": [["    node bin/list.js\n", "    node bin/list.js\n\n--limit N, --reverse, --json\n"]],
      "bin/list.js": [['console.log(names.join("\\n"));', 'const stop = (m) => { console.error(m); process.exit(2); };\nlet limit = Infinity, json = false;\nconst args = process.argv.slice(2);\nwhile (args.length) {\n  const a = args.shift();\n  if (a === "--limit") { const n = args.shift() ?? ""; if (!/^[1-9]\\d*$/.test(n)) stop("limit must be 1 or more"); limit = Number(n); }\n  else if (a === "--reverse") names.reverse();\n  else if (a === "--json") json = true;\n  else stop(`unknown option: ${a}`);\n}\nconst shown = names.slice(0, limit);\nconsole.log(json ? JSON.stringify(shown) : shown.join("\\n"));']],
    },
  },
  {
    id: "undo-history",
    request: "Add undo() and redo() to the editor in src/editor.js. undo takes back the last insert or remove, redo brings it back, and both return false when there is nothing to do and true otherwise. A new change after an undo clears what could be redone. A change that alters nothing (inserting an empty string, removing nothing) must not count as a step.",
    files: {
      "package.json": pkg("editor"),
      "src/editor.js": 'class Editor {\n  constructor(text = "") {\n    this.text = text;\n  }\n  /** Puts text in at a position, or at the end when the position is past it. */\n  insert(at, text) {\n    this.text = this.text.slice(0, at) + text + this.text.slice(at);\n  }\n  /** Takes out `count` characters. Fewer when the text ends first. */\n  remove(at, count) {\n    this.text = this.text.slice(0, at) + this.text.slice(at + count);\n  }\n}\nmodule.exports = { Editor };\n',
      "test/editor.test.js": test('const { Editor } = require("../src/editor.js");\ntest("insert", () => {\n  const e = new Editor("ac");\n  e.insert(1, "b");\n  assert.equal(e.text, "abc");\n});\n'),
    },
    checks: [
      ["undo and redo", 'const e = new (need("src/editor.js").Editor)("ac"); e.insert(1, "b"); e.remove(0, 1); eq(e.undo(), true); eq(e.text, "abc"); eq(e.undo(), true); eq(e.text, "ac"); eq(e.redo(), true); eq(e.text, "abc"); eq(e.redo(), true); eq(e.text, "bc");'],
      ["nothing to do", 'const e = new (need("src/editor.js").Editor)("x"); eq([e.undo(), e.redo(), e.text], [false, false, "x"]);'],
      ["a new change clears redo", 'const e = new (need("src/editor.js").Editor)(""); e.insert(0, "a"); e.undo(); e.insert(0, "b"); eq(e.redo(), false); eq(e.text, "b");'],
      ["empty changes are no step", 'const e = new (need("src/editor.js").Editor)("a"); e.insert(1, "b"); e.insert(0, ""); e.remove(9, 2); e.remove(0, 0); eq(e.undo(), true); eq(e.text, "a"); eq(e.undo(), false);'],
      ["empty changes keep redo", 'const e = new (need("src/editor.js").Editor)("a"); e.insert(1, "b"); e.undo(); e.insert(0, ""); eq(e.redo(), true); eq(e.text, "ab");'],
    ],
    solve: { "src/editor.js": 'class Editor {\n  #done = [];\n  #undone = [];\n  constructor(text = "") {\n    this.text = text;\n  }\n  #change(next) {\n    if (next === this.text) return;\n    this.#done.push(this.text);\n    this.#undone = [];\n    this.text = next;\n  }\n  #move(from, to) {\n    if (!from.length) return false;\n    to.push(this.text);\n    this.text = from.pop();\n    return true;\n  }\n  insert(at, text) {\n    this.#change(this.text.slice(0, at) + text + this.text.slice(at));\n  }\n  remove(at, count) {\n    this.#change(this.text.slice(0, at) + this.text.slice(at + count));\n  }\n  undo() {\n    return this.#move(this.#done, this.#undone);\n  }\n  redo() {\n    return this.#move(this.#undone, this.#done);\n  }\n}\nmodule.exports = { Editor };\n' },
  },
];
