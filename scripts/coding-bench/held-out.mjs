// Tasks kept apart: run them only to confirm a change that was tuned on tasks.mjs, never while tuning.
const pkg = (name) => JSON.stringify({ name, version: "1.0.0", scripts: { test: "node --test" } }, null, 2) + "\n";
const test = (body) => `const test = require("node:test");\nconst assert = require("node:assert");\n${body}`;

export const heldOut = [
  {
    id: "shared-list-default",
    request: "Tags added to one note show up on other notes. Please fix it.",
    files: {
      "package.json": pkg("notes"),
      "src/note.js": 'const NO_TAGS = [];\nfunction createNote(title, tags = NO_TAGS) {\n  return { title, tags, tag(name) { this.tags.push(name); } };\n}\nmodule.exports = { createNote };\n',
      "src/folder.js": 'const EMPTY = [];\nfunction createFolder(name, notes) {\n  return { name, notes: notes ?? EMPTY, add(note) { this.notes.push(note); } };\n}\nmodule.exports = { createFolder };\n',
      "src/person.js": 'const base = { name: "", groups: [] };\nfunction createPerson(given) {\n  const person = { ...base, ...given };\n  person.join = (group) => person.groups.push(group);\n  return person;\n}\nmodule.exports = { createPerson };\n',
      "test/note.test.js": test('const { createNote } = require("../src/note.js");\ntest("tags", () => {\n  const n = createNote("a");\n  n.tag("x");\n  assert.deepEqual(n.tags, ["x"]);\n});\n'),
    },
    checks: [
      ["notes are apart", 'const { createNote: c } = need("src/note.js"); const a = c("a"), b = c("b"); a.tag("x"); eq([a.tags, b.tags], [["x"], []]);'],
      ["folders had it too", 'const { createFolder: c } = need("src/folder.js"); const a = c("a"), b = c("b"); a.add(1); eq([a.notes, b.notes], [[1], []]);'],
      ["people had it too", 'const { createPerson: c } = need("src/person.js"); const a = c({ name: "a" }), b = c({ name: "b" }); a.join("g"); eq([a.groups, b.groups], [["g"], []]);'],
    ],
    solve: { "src/note.js": [["tags = NO_TAGS", "tags = []"]], "src/folder.js": [["notes ?? EMPTY", "notes ?? []"]], "src/person.js": [["{ ...base, ...given }", "{ ...base, groups: [], ...given }"]] },
  },
  {
    id: "duration-text",
    request: 'Write parseDuration(text) in src/duration.js. It turns text such as "1h 30m", "45s", "2h" or "1h30m10s" into seconds. Units are h, m and s, in that order, each at most once, with optional spaces between parts and around the whole. Upper case is fine. Anything else, including empty text, throws an Error whose message is "not a duration: " followed by the text as given. Add tests.',
    files: {
      "package.json": pkg("duration"),
      "src/duration.js": "module.exports = {};\n",
      "test/duration.test.js": test('test("placeholder", () => assert.ok(true));\n'),
    },
    checks: [
      ["simple", 'const { parseDuration: p } = need("src/duration.js"); eq([p("1h 30m"), p("45s"), p("2h"), p("1h30m10s"), p("90m")], [5400, 45, 7200, 5410, 5400]);'],
      ["spaces and case", 'const { parseDuration: p } = need("src/duration.js"); eq([p("  1H 5S "), p("0s")], [3605, 0]);'],
      ["refuses the rest", 'const { parseDuration: p } = need("src/duration.js"); for (const bad of ["", "  ", "5", "30m 1h", "1h 1h", "1.5h", "-1h", "1h x", "h"]) { let m; try { p(bad); } catch (e) { m = e.message; } eq(m, "not a duration: " + bad); }'],
      ["has tests", 'if (!/parseDuration/.test(read("test/duration.test.js"))) throw new Error("none"); eq(cp.spawnSync("node", ["--test"]).status, 0);'],
    ],
    solve: {
      "src/duration.js": 'function parseDuration(text) {\n  const m = /^\\s*(?:(\\d+)h)?\\s*(?:(\\d+)m)?\\s*(?:(\\d+)s)?\\s*$/i.exec(text);\n  if (!m || (m[1] ?? m[2] ?? m[3]) === undefined) throw new Error(`not a duration: ${text}`);\n  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);\n}\nmodule.exports = { parseDuration };\n',
      "test/duration.test.js": test('const { parseDuration } = require("../src/duration.js");\ntest("minutes", () => assert.equal(parseDuration("2m"), 120));\n'),
    },
  },
  {
    id: "stored-field-renamed",
    request: "Rename the field `mail` to `email` on users everywhere in the code. Files saved by older versions still have `mail`, and loading them must keep working: a loaded user always has `email` and never `mail`.",
    files: {
      "package.json": pkg("users"),
      "src/store.js": 'const { readFileSync, writeFileSync } = require("node:fs");\nconst save = (file, users) => writeFileSync(file, JSON.stringify(users));\nconst load = (file) => JSON.parse(readFileSync(file, "utf8"));\nmodule.exports = { save, load };\n',
      "src/users.js": "const createUser = (name, mail) => ({ name, mail: mail.toLowerCase() });\nconst findByMail = (users, mail) => users.find((u) => u.mail === mail.toLowerCase());\nmodule.exports = { createUser, findByMail };\n",
      "src/export.js": 'const FIELDS = ["name", "mail"];\nconst toCsv = (users) => [FIELDS.join(","), ...users.map((u) => FIELDS.map((f) => u[f]).join(","))].join("\\n");\nmodule.exports = { toCsv };\n',
      "src/greet.js": "const greet = ({ name, mail }) => `${name} <${mail}>`;\nmodule.exports = { greet };\n",
      "test/users.test.js": test('const { createUser } = require("../src/users.js");\ntest("name", () => assert.equal(createUser("Ann", "A@B").name, "Ann"));\n'),
    },
    checks: [
      ["new users", 'eq(need("src/users.js").createUser("Ann", "A@B"), { name: "Ann", email: "a@b" });'],
      ["looking up", 'const u = need("src/users.js"); const find = u.findByMail ?? u.findByEmail; eq(find([{ name: "A", email: "a@b" }], "A@b").name, "A");'],
      ["export", 'eq(need("src/export.js").toCsv([{ name: "A", email: "a@b" }]), "name,email\\nA,a@b");'],
      ["greeting", 'eq(need("src/greet.js").greet({ name: "A", email: "a@b" }), "A <a@b>");'],
      ["old files load", 'fs.writeFileSync("old.json", JSON.stringify([{ name: "A", mail: "a@b" }, { name: "B", email: "b@b" }])); try { eq(need("src/store.js").load("old.json").map((u) => ({ ...u })), [{ name: "A", email: "a@b" }, { name: "B", email: "b@b" }]); } finally { fs.rmSync("old.json"); }'],
    ],
    solve: {
      "src/store.js": [['JSON.parse(readFileSync(file, "utf8"))', 'JSON.parse(readFileSync(file, "utf8")).map(({ mail, ...user }) => (user.email === undefined && mail !== undefined ? { ...user, email: mail } : user))']],
      "src/users.js": [["mail: mail.toLowerCase()", "email: mail.toLowerCase()"], ["u.mail ===", "u.email ==="]],
      "src/export.js": [['"mail"', '"email"']],
      "src/greet.js": [["{ name, mail }", "{ name, email }"], ["${mail}", "${email}"]],
    },
  },
  {
    id: "event-listeners",
    request: "In src/events.js, a listener that removes itself while an event is being sent makes the next listener miss that event. Fix that. Also add once(name, listener), which hears an event one time only and can be taken off again with off(name, listener) before that.",
    files: {
      "package.json": pkg("events"),
      "src/events.js": "class Events {\n  #heard = {};\n  on(name, listener) {\n    (this.#heard[name] ??= []).push(listener);\n  }\n  off(name, listener) {\n    const list = this.#heard[name] ?? [];\n    const at = list.indexOf(listener);\n    if (at >= 0) list.splice(at, 1);\n  }\n  emit(name, value) {\n    for (const listener of this.#heard[name] ?? []) listener(value);\n  }\n}\nmodule.exports = { Events };\n",
      "test/events.test.js": test('const { Events } = require("../src/events.js");\ntest("hears", () => {\n  const e = new Events();\n  let got;\n  e.on("a", (v) => (got = v));\n  e.emit("a", 1);\n  assert.equal(got, 1);\n});\n'),
    },
    checks: [
      ["nobody misses it", 'const e = new (need("src/events.js").Events)(); const got = []; const first = () => { got.push(1); e.off("a", first); }; e.on("a", first); e.on("a", () => got.push(2)); e.emit("a"); e.emit("a"); eq(got, [1,2,2]);'],
      ["once", 'const e = new (need("src/events.js").Events)(); const got = []; e.once("a", (v) => got.push(v)); e.on("a", (v) => got.push(v * 10)); e.emit("a", 1); e.emit("a", 2); eq(got, [1,10,20]);'],
      ["once can be taken off", 'const e = new (need("src/events.js").Events)(); let n = 0; const l = () => n++; e.once("a", l); e.off("a", l); e.emit("a"); eq(n, 0);'],
      ["once, sent again from inside", 'const e = new (need("src/events.js").Events)(); let n = 0; e.once("a", () => { n++; if (n < 5) e.emit("a"); }); e.emit("a"); eq(n, 1);'],
    ],
    solve: { "src/events.js": 'class Events {\n  #heard = {};\n  on(name, listener) {\n    (this.#heard[name] ??= []).push({ listener, call: listener });\n  }\n  once(name, listener) {\n    const entry = { listener, call: (value) => { this.#drop(name, entry); listener(value); } };\n    (this.#heard[name] ??= []).push(entry);\n  }\n  #drop(name, entry) {\n    const list = this.#heard[name] ?? [];\n    const at = list.indexOf(entry);\n    if (at >= 0) list.splice(at, 1);\n  }\n  off(name, listener) {\n    this.#drop(name, (this.#heard[name] ?? []).find((e) => e.listener === listener));\n  }\n  emit(name, value) {\n    for (const { call } of [...(this.#heard[name] ?? [])]) call(value);\n  }\n}\nmodule.exports = { Events };\n' },
  },
];
