// Longer tasks with rules that pull against each other. They tell strong models and thinking levels apart, which tasks.mjs is too easy for.
const pkg = (name) => JSON.stringify({ name, version: "1.0.0", scripts: { test: "node --test" } }, null, 2) + "\n";
const test = (body) => `const test = require("node:test");\nconst assert = require("node:assert");\n${body}`;

export const hard = [
  {
    id: "formula",
    request:
      'Write evaluate(text, values) in src/formula.js, which works out a formula such as "2 * (price + 1)" and returns a number. `values` holds the names, as in { price: 4 }.\n\n- Numbers like 12, 0.5 and .5. Names start with a letter or _ and go on with letters, digits and _.\n- + - * / and ^ with the usual order. ^ goes from right to left, so 2^3^2 is 512. A minus in front binds less than ^, so -2^2 is -4, but 2^-1 is 0.5 and 2*-3 is -6. No plus in front.\n- min(...) and max(...) take one or more formulas with commas between them. A value may be called min too: it is the function only when a ( follows.\n- A % after a number, a name or a closing ) divides it by 100, and binds more than ^. It can stand there more than once.\n- Spaces may stand between any two parts.\n- Anything wrong throws an Error with the message "bad formula at N". N counts from 0 and is where the first part that can\'t stand there begins, or the length of the text if it ends too early. A name that `values` doesn\'t have itself is wrong at its own place, and so are things like toString.\n- Don\'t use eval or new Function.\n\nAdd tests.',
    files: {
      "package.json": pkg("formula"),
      "src/formula.js": "module.exports = {};\n",
      "test/formula.test.js": test('test("placeholder", () => assert.ok(true));\n'),
    },
    checks: [
      ["order", 'const { evaluate: e } = need("src/formula.js"); eq(["2 * (price + 1)", "2^3^2", "10-4-3", "24/4/2", ".5+0.5", "2+3*4^2"].map((t) => e(t, { price: 4 })), [10, 512, 3, 3, 1, 50]);'],
      ["minus in front", 'const { evaluate: e } = need("src/formula.js"); eq(["-2^2", "2^-1", "2*-3", "--3", "2--3", "2^-2^0", "(-2)^2"].map((t) => e(t, {})), [-4, 0.5, -6, 3, 5, 0.5, 4]);'],
      ["percent", 'const { evaluate: e } = need("src/formula.js"); eq(["50%", "200%^2", "(20+30)% * 10", "a %", "5000%%", "2^100%"].map((t) => e(t, { a: 25 })), [0.5, 4, 5, 0.25, 0.5, 2]);'],
      ["min and max", 'const { evaluate: e } = need("src/formula.js"); eq(["min(3, 1+1, 9)", "max(4)", "max ( 1 , min(5,6) )", "min + 1", "-max(1,2)^2"].map((t) => e(t, { min: 7 })), [2, 4, 5, 8, -4]);'],
      ["where it is wrong", 'const { evaluate: e } = need("src/formula.js"); const at = (t) => { try { e(t, { a: 1 }); return "fine"; } catch (x) { return x.message; } }; eq(["", "  ", "1 +", "1 2", "+1", "(1", "1)", "min()", "min(1,)", "2 * b", "toString", "1 $ 2", "a(1)", "1 . 2", "%", "max(1 2)"].map(at), [0, 2, 3, 2, 0, 2, 1, 4, 6, 4, 0, 2, 1, 2, 0, 6].map((n) => "bad formula at " + n));'],
      ["no eval", 'if (/\\beval\\s*\\(|new Function|Function\\(/.test(read("src/formula.js").replace(/\\/\\*[^]*?\\*\\/|\\/\\/.*/g, ""))) throw new Error("eval");'],
      ["has tests", 'if (!/evaluate/.test(read("test/formula.test.js"))) throw new Error("none"); eq(cp.spawnSync("node", ["--test"]).status, 0);'],
    ],
    solve: {
      "src/formula.js": `function evaluate(text, values) {
  const parts = [];
  const shape = /\\s*(?:(\\d+(?:\\.\\d+)?|\\.\\d+)|([A-Za-z_]\\w*)|([-+*/^%(),]))/y;
  const fail = (at) => { throw new Error(\`bad formula at \${at}\`); };
  while (shape.lastIndex < text.length) {
    const from = shape.lastIndex;
    const m = shape.exec(text);
    if (!m) {
      const rest = /^\\s*/.exec(text.slice(from))[0].length;
      parts.push({ kind: from + rest === text.length ? "end" : "bad", at: from + rest });
      break;
    }
    const word = m[1] ?? m[2] ?? m[3];
    parts.push({ kind: m[1] ? "number" : m[2] ? "name" : word, word, at: shape.lastIndex - word.length });
  }
  parts.push({ kind: "end", at: text.length });
  let i = 0;
  const is = (kind) => parts[i].kind === kind && ++i > 0;
  const want = (kind) => is(kind) || fail(parts[i].at);
  const sum = () => {
    let n = product();
    for (;;) if (is("+")) n += product(); else if (is("-")) n -= product(); else return n;
  };
  const product = () => {
    let n = signed();
    for (;;) if (is("*")) n *= signed(); else if (is("/")) n /= signed(); else return n;
  };
  const signed = () => (is("-") ? -signed() : power());
  const power = () => {
    let n = single();
    while (is("%")) n /= 100;
    return is("^") ? n ** signed() : n;
  };
  const single = () => {
    const part = parts[i];
    if (is("number")) return Number(part.word);
    if (is("(")) { const n = sum(); want(")"); return n; }
    if (part.kind !== "name") fail(part.at);
    i++;
    if ((part.word === "min" || part.word === "max") && is("(")) {
      const all = [sum()];
      while (is(",")) all.push(sum());
      want(")");
      return Math[part.word](...all);
    }
    return Object.hasOwn(values, part.word) ? values[part.word] : fail(part.at);
  };
  const n = sum();
  want("end");
  return n;
}
module.exports = { evaluate };
`,
      "test/formula.test.js": test('const { evaluate } = require("../src/formula.js");\ntest("adds", () => assert.equal(evaluate("1+2", {}), 3));\n'),
    },
  },
  {
    id: "job-queue",
    request:
      "src/queue.js runs jobs a few at a time. People report that it stops for good after a job throws, and that idle() sometimes resolves while jobs still wait. Fix both, and add:\n\n- add(job, { priority = 0, signal }): a higher priority starts first, and equal ones in the order they were added.\n- If `signal` aborts while the job waits, it never runs, and its promise rejects with signal.reason at once. The same if the signal is aborted already. Once a job runs, aborting changes nothing for the queue. The job gets the signal as its first argument.\n- pause() and resume(): while paused nothing new starts, and jobs that run go on.\n- idle() resolves when nothing runs and nothing waits, also when the last waiting job was aborted. It never rejects.\n\nA job may be a plain function that throws or returns a value. No listener may stay on a signal once its job has started or ended. Add tests.",
    files: {
      "package.json": pkg("queue"),
      "src/queue.js":
        "class Queue {\n  #limit;\n  #running = 0;\n  #waiting = [];\n  #idle = [];\n  constructor(limit) {\n    this.#limit = limit;\n  }\n  add(job) {\n    return new Promise((resolve, reject) => {\n      this.#waiting.push({ job, resolve, reject });\n      this.#next();\n    });\n  }\n  async #next() {\n    if (this.#running >= this.#limit || !this.#waiting.length) return;\n    const { job, resolve } = this.#waiting.shift();\n    this.#running++;\n    resolve(await job());\n    this.#running--;\n    if (!this.#running) for (const done of this.#idle.splice(0)) done();\n    this.#next();\n  }\n  idle() {\n    return new Promise((resolve) => (this.#running ? this.#idle.push(resolve) : resolve()));\n  }\n}\nmodule.exports = { Queue };\n",
      "test/queue.test.js": test('const { Queue } = require("../src/queue.js");\ntest("answers", async () => {\n  assert.equal(await new Queue(1).add(async () => 5), 5);\n});\n'),
    },
    checks: [
      ["goes on after a throw", 'const q = new (need("src/queue.js").Queue)(1); const a = q.add(() => { throw new Error("no"); }).catch((e) => e.message); const b = q.add(async () => { throw new Error("nor"); }).catch((e) => e.message); eq(await Promise.all([a, b, q.add(() => 3)]), ["no", "nor", 3]);'],
      ["idle waits for all", 'const q = new (need("src/queue.js").Queue)(1); let n = 0; for (let i = 0; i < 4; i++) q.add(async () => { await tick(); n++; }); await q.idle(); eq(n, 4); await q.idle();'],
      ["limit", 'const q = new (need("src/queue.js").Queue)(2); let now = 0, most = 0; await Promise.all([1,2,3,4,5,6].map((i) => q.add(async () => { most = Math.max(most, ++now); await tick(); now--; if (i === 3) throw 1; }).catch(() => 0))); eq(most, 2);'],
      ["priority", 'const q = new (need("src/queue.js").Queue)(1); const got = []; q.pause(); for (const [n, priority] of [["a", 0], ["b", 5], ["c", 0], ["d", 5], ["e", -1]]) q.add(() => { got.push(n); }, { priority }); await tick(); eq(got, []); q.resume(); await q.idle(); eq(got.join(""), "bdace");'],
      ["resume fills every place", 'const q = new (need("src/queue.js").Queue)(3); let now = 0, most = 0; q.pause(); for (let i = 0; i < 6; i++) q.add(async () => { most = Math.max(most, ++now); await tick(); now--; }); q.resume(); await q.idle(); eq(most, 3);'],
      ["abort while waiting", 'const q = new (need("src/queue.js").Queue)(1); const c = new AbortController(); let ran = false; let free; q.add(() => new Promise((r) => (free = r))); const p = q.add(() => { ran = true; }, { signal: c.signal }).then(() => "ran", (e) => e); const why = new Error("gone"); c.abort(why); const first = await Promise.race([p, tick().then(() => "late")]); eq(first === why, true); free(); await q.idle(); eq(ran, false);'],
      ["aborted before", 'const q = new (need("src/queue.js").Queue)(1); let ran = false; const e = await q.add(() => { ran = true; }, { signal: AbortSignal.abort("no") }).catch((x) => x); eq([e, ran], ["no", false]); await q.idle(); eq(await q.add(() => 1), 1);'],
      ["idle after the last abort", 'const q = new (need("src/queue.js").Queue)(1); q.pause(); const c = new AbortController(); q.add(() => 1, { signal: c.signal }).catch(() => 0); let over = false; q.idle().then(() => (over = true)); await tick(); eq(over, false); c.abort(); await tick(); eq(over, true);'],
      ["no listener left", 'const { getEventListeners } = require("node:events"); const q = new (need("src/queue.js").Queue)(1); const c = new AbortController(); let during; let given; await q.add((s) => { given = s; during = getEventListeners(c.signal, "abort").length; }, { signal: c.signal }); eq([during, getEventListeners(c.signal, "abort").length, given === c.signal], [0, 0, true]); q.pause(); const d = new AbortController(); const p = q.add(() => 1, { signal: d.signal }).catch(() => 0); d.abort(); await p; eq(getEventListeners(d.signal, "abort").length, 0);'],
      ["abort while it runs", 'const q = new (need("src/queue.js").Queue)(1); const c = new AbortController(); const p = q.add(async () => { await tick(); return "kept"; }, { signal: c.signal }); await new Promise((r) => setTimeout(r, 1)); c.abort(); eq(await p, "kept"); eq(await q.add(() => 2), 2);'],
      ["has tests", 'if (!/abort/i.test(read("test/queue.test.js"))) throw new Error("none"); eq(cp.spawnSync("node", ["--test"]).status, 0);'],
    ],
    solve: {
      "src/queue.js": `class Queue {
  #limit;
  #running = 0;
  #waiting = [];
  #idle = [];
  #isPaused = false;
  constructor(limit) {
    this.#limit = limit;
  }
  add(job, { priority = 0, signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const entry = { job, resolve, reject, priority, signal };
      entry.gone = () => {
        this.#waiting.splice(this.#waiting.indexOf(entry), 1);
        reject(signal.reason);
        this.#settle();
      };
      signal?.addEventListener("abort", entry.gone, { once: true });
      const at = this.#waiting.findIndex((e) => e.priority < priority);
      this.#waiting.splice(at < 0 ? this.#waiting.length : at, 0, entry);
      this.#fill();
    });
  }
  pause() {
    this.#isPaused = true;
  }
  resume() {
    this.#isPaused = false;
    this.#fill();
  }
  #fill() {
    while (!this.#isPaused && this.#running < this.#limit && this.#waiting.length) void this.#run(this.#waiting.shift());
  }
  async #run({ job, resolve, reject, signal, gone }) {
    signal?.removeEventListener("abort", gone);
    this.#running++;
    try {
      resolve(await job(signal));
    } catch (e) {
      reject(e);
    }
    this.#running--;
    this.#fill();
    this.#settle();
  }
  #settle() {
    if (!this.#running && !this.#waiting.length) for (const done of this.#idle.splice(0)) done();
  }
  idle() {
    return new Promise((resolve) => (this.#running || this.#waiting.length ? this.#idle.push(resolve) : resolve()));
  }
}
module.exports = { Queue };
`,
      "test/queue.test.js": test('const { Queue } = require("../src/queue.js");\ntest("abort", async () => {\n  await assert.rejects(new Queue(1).add(() => 1, { signal: AbortSignal.abort(new Error("x")) }));\n});\n'),
    },
  },
  {
    id: "line-merge",
    request:
      'Write merge(base, ours, theirs) in src/merge.js. All three are arrays of lines: two people each changed `base`. It returns { lines, conflicts }, where conflicts is a count.\n\n- What only one of them changed, added or removed is taken.\n- What both changed in exactly the same way is taken once and is no conflict.\n- When both changed the same lines of `base` differently, or both put different lines in at the same place, that is one conflict: the lines "<<<<<<< ours", our lines, "=======", their lines, ">>>>>>> theirs" stand there. Only the lines of `base` that either of them changed are inside it, with both sides\' version of those lines.\n- Changes to lines right next to each other, with no unchanged line between them, count as the same place. Lines put in directly before or after a line the other one changed or removed do too.\n- Unchanged lines between two changes keep them apart, even a single one.\n- Work out what each one changed with a longest common subsequence, so the fewest lines count as changed. The three arrays must not be changed. 2,000 lines should take less than a second.\n\nAdd tests.',
    files: {
      "package.json": pkg("merge"),
      "src/merge.js": "module.exports = {};\n",
      "test/merge.test.js": test('test("placeholder", () => assert.ok(true));\n'),
    },
    checks: [
      ["one side only", 'const { merge: m } = need("src/merge.js"); const s = (t) => t.split(""); eq([m(s("abcde"), s("aXcde"), s("abcdY")), m(s("abc"), s("abc"), s("ac")), m(s("abc"), s("Zabc"), s("abcQ"))], [{ lines: s("aXcdY"), conflicts: 0 }, { lines: s("ac"), conflicts: 0 }, { lines: s("ZabcQ"), conflicts: 0 }]);'],
      ["the same on both", 'const { merge: m } = need("src/merge.js"); const s = (t) => t.split(""); eq([m(s("abc"), s("aXc"), s("aXc")), m(s("ab"), s("aNb"), s("aNb")), m(s("abc"), s("ac"), s("ac")), m([], ["x"], ["x"])], [{ lines: s("aXc"), conflicts: 0 }, { lines: s("aNb"), conflicts: 0 }, { lines: s("ac"), conflicts: 0 }, { lines: ["x"], conflicts: 0 }]);'],
      ["conflict", 'const { merge: m } = need("src/merge.js"); const s = (t) => t.split(""); const c = (o, t) => ["<<<<<<< ours", ...s(o), "=======", ...s(t), ">>>>>>> theirs"]; eq([m(s("abc"), s("aXc"), s("aYZc")), m(s("ab"), s("a1b"), s("a2b")), m(s("abc"), s("aXc"), s("ac")), m([], ["p"], ["q"])], [{ lines: ["a", ...c("X", "YZ"), "c"], conflicts: 1 }, { lines: ["a", ...c("1", "2"), "b"], conflicts: 1 }, { lines: ["a", ...c("X", ""), "c"], conflicts: 1 }, { lines: c("p", "q"), conflicts: 1 }]);'],
      ["neighbours are one place", 'const { merge: m } = need("src/merge.js"); const s = (t) => t.split(""); const c = (o, t) => ["<<<<<<< ours", ...s(o), "=======", ...s(t), ">>>>>>> theirs"]; eq([m(s("abcd"), s("aXcd"), s("abYd")), m(s("abc"), s("aXc"), s("abNc")), m(s("abc"), s("aNbc"), s("ac")), m(s("abcdef"), s("aXYdef"), s("abcZef"))], [{ lines: ["a", ...c("Xc", "bY"), "d"], conflicts: 1 }, { lines: ["a", ...c("X", "bN"), "c"], conflicts: 1 }, { lines: ["a", ...c("Nb", ""), "c"], conflicts: 1 }, { lines: ["a", ...c("XYd", "bcZ"), "e", "f"], conflicts: 1 }]);'],
      ["one line keeps them apart", 'const { merge: m } = need("src/merge.js"); const s = (t) => t.split(""); eq([m(s("abc"), s("Xbc"), s("abY")), m(s("abcde"), s("1bcd2"), s("abZde"))], [{ lines: s("XbY"), conflicts: 0 }, { lines: s("1bZd2"), conflicts: 0 }]);'],
      ["a chain is one", 'const { merge: m } = need("src/merge.js"); const s = (t) => t.split(""); const c = (o, t) => ["<<<<<<< ours", ...s(o), "=======", ...s(t), ">>>>>>> theirs"]; eq(m(s("abcdefg"), s("aXYdeZg"), s("abPQRfg")), { lines: ["a", ...c("XYdeZ", "bPQRf"), "g"], conflicts: 1 });'],
      ["long, and nothing changed in place", 'const { merge: m } = need("src/merge.js"); const b = Array.from({ length: 2000 }, (_, i) => "l" + (i % 700) + "-" + i); const o = b.slice(); o[10] = "o"; o.splice(900, 3); const t = b.slice(); t[1500] = "t"; t.unshift("top"); const all = [b, o, t].map((x) => JSON.stringify(x)); const from = Date.now(); const r = m(b, o, t); if (Date.now() - from > 1000) throw new Error("slow"); eq([b, o, t].map((x) => JSON.stringify(x)), all); const w = b.slice(); w[10] = "o"; w[1500] = "t"; w.splice(900, 3); w.unshift("top"); eq(r, { lines: w, conflicts: 0 });'],
      ["has tests", 'if (!/merge/.test(read("test/merge.test.js").replace("placeholder", ""))) throw new Error("none"); eq(cp.spawnSync("node", ["--test"]).status, 0);'],
    ],
    solve: {
      "src/merge.js": `/** Where to differs from base, as [from, to, fromThere, toThere], going by a longest common subsequence. */
function changes(base, to) {
  const wide = to.length + 1;
  const best = new Uint32Array((base.length + 1) * wide);
  for (let i = base.length - 1; i >= 0; i--)
    for (let j = to.length - 1; j >= 0; j--) best[i * wide + j] = base[i] === to[j] ? best[(i + 1) * wide + j + 1] + 1 : Math.max(best[(i + 1) * wide + j], best[i * wide + j + 1]);
  const found = [];
  let i = 0, j = 0;
  while (i < base.length || j < to.length) {
    const from = i, there = j;
    while (!(i < base.length && j < to.length && base[i] === to[j]) && (i < base.length || j < to.length)) {
      if (j >= to.length || (i < base.length && best[(i + 1) * wide + j] >= best[i * wide + j + 1])) i++;
      else j++;
    }
    if (i > from || j > there) found.push([from, i, there, j]);
    while (i < base.length && j < to.length && base[i] === to[j]) i++, j++;
  }
  return found;
}

function merge(base, ours, theirs) {
  const sides = [{ now: ours, list: changes(base, ours), moved: 0 }, { now: theirs, list: changes(base, theirs), moved: 0 }];
  const lines = [];
  let at = 0, conflicts = 0;
  for (;;) {
    const firsts = sides.map((s) => s.list[0]?.[0] ?? Infinity);
    const from = Math.min(...firsts);
    if (from === Infinity) break;
    let to = from;
    const took = [[], []];
    for (let grew = true; grew; ) {
      grew = false;
      sides.forEach((s, n) => {
        while (s.list.length && s.list[0][0] <= to) {
          const c = s.list.shift();
          took[n].push(c);
          to = Math.max(to, c[1]);
          grew = true;
        }
      });
    }
    lines.push(...base.slice(at, from));
    const [mine, other] = sides.map((s, n) => {
      const start = from + s.moved;
      for (const [a, b, c, d] of took[n]) s.moved += d - c - (b - a);
      return s.now.slice(start, to + s.moved);
    });
    const isSame = mine.length === other.length && mine.every((l, n) => l === other[n]);
    if (!took[1].length || isSame) lines.push(...mine);
    else if (!took[0].length) lines.push(...other);
    else {
      conflicts++;
      lines.push("<<<<<<< ours", ...mine, "=======", ...other, ">>>>>>> theirs");
    }
    at = to;
  }
  lines.push(...base.slice(at));
  return { lines, conflicts };
}
module.exports = { merge };
`,
      "test/merge.test.js": test('const { merge } = require("../src/merge.js");\ntest("merge", () => assert.deepEqual(merge(["a"], ["b"], ["a"]), { lines: ["b"], conflicts: 0 }));\n'),
    },
  },
  {
    id: "booking-times",
    request:
      'src/slots.js finds free times in a day for a booking page. It is wrong in several ways, and the shop has sent this description of what it should do. Make freeSlots(day, bookings, now) follow it, and correct whatever else in src/ breaks it.\n\n- `day` is { opens: "09:00", closes: "17:00", length: 30, gap: 10, breaks: [["12:00", "13:00"]] }. Times are "HH:MM" on one day, and closes may be "24:00". It returns the start times as "HH:MM", earliest first.\n- A slot is `length` minutes and has to end by closing time. Ending exactly then is fine.\n- Slots start at opening time and then every `length` minutes. After a break the count starts again at the end of the break. Breaks may overlap, touch, be out of order, or reach outside opening hours.\n- A slot can\'t overlap a break, but may touch one.\n- Around every booking [start, end] there must be `gap` free minutes on both sides. The gap doesn\'t apply to breaks or to opening and closing.\n- `now` is "HH:MM" or left out. A slot that starts at or before it isn\'t offered.\n- Nothing given may be changed.\n\nAdd tests.',
    files: {
      "package.json": pkg("booking"),
      "src/time.js": 'const toMinutes = (text) => {\n  const [h, m] = text.split(":");\n  return parseInt(h) * 60 + parseInt(m);\n};\nconst toText = (n) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;\nconst overlap = (a, b) => a[0] <= b[1] && b[0] <= a[1];\nmodule.exports = { toMinutes, toText, overlap };\n',
      "src/slots.js": 'const { toMinutes, toText, overlap } = require("./time.js");\n\nfunction freeSlots(day, bookings, now) {\n  const breaks = day.breaks.sort().map((b) => b.map(toMinutes));\n  const taken = bookings.map(([from, to]) => [toMinutes(from), toMinutes(to) + day.gap]);\n  const found = [];\n  for (let at = toMinutes(day.opens); at + day.length < toMinutes(day.closes); at += day.length) {\n    const slot = [at, at + day.length];\n    if ([...breaks, ...taken].some((b) => overlap(slot, b))) continue;\n    if (now && toText(at) < now) continue;\n    found.push(toText(at));\n  }\n  return found;\n}\nmodule.exports = { freeSlots };\n',
      "src/week.js": 'const { overlap, toMinutes } = require("./time.js");\n// Two shifts clash when they share any time. One may start when the other ends.\nconst clash = (a, b) => overlap(a.map(toMinutes), b.map(toMinutes));\nmodule.exports = { clash };\n',
      "test/slots.test.js": test('const { freeSlots } = require("../src/slots.js");\ntest("a short day", () => assert.deepEqual(freeSlots({ opens: "10:00", closes: "11:15", length: 30, gap: 0, breaks: [] }, []), ["10:00", "10:30"]));\n'),
    },
    checks: [
      ["plain", 'const { freeSlots: f } = need("src/slots.js"); eq([f({ opens: "09:00", closes: "10:30", length: 30, gap: 10, breaks: [] }, []), f({ opens: "23:00", closes: "24:00", length: 30, gap: 0, breaks: [] }, []), f({ opens: "09:00", closes: "09:20", length: 30, gap: 0, breaks: [] }, [])], [["09:00","09:30","10:00"], ["23:00","23:30"], []]);'],
      ["breaks start the count again", 'const { freeSlots: f } = need("src/slots.js"); eq(f({ opens: "09:00", closes: "12:00", length: 40, gap: 0, breaks: [["10:00", "10:15"]] }, []), ["09:00", "10:15", "10:55"]);'],
      ["untidy breaks", 'const { freeSlots: f } = need("src/slots.js"); const d = { opens: "09:00", closes: "12:00", length: 30, gap: 0 }; eq([f({ ...d, breaks: [["11:00", "11:10"], ["09:30", "10:00"], ["09:40", "10:05"], ["10:05", "10:10"]] }, []), f({ ...d, breaks: [["08:00", "09:10"], ["11:30", "13:00"]] }, []), f({ ...d, breaks: [["09:30", "11:20"], ["10:00", "10:10"]] }, []), f({ ...d, breaks: [["08:00", "08:30"]] }, [])], [["09:00","10:10","11:10"], ["09:10","09:40","10:10","10:40"], ["09:00","11:20"], ["09:00","09:30","10:00","10:30","11:00","11:30"]]);'],
      ["gaps on both sides", 'const { freeSlots: f } = need("src/slots.js"); const d = { opens: "09:00", closes: "12:00", length: 30, gap: 10, breaks: [] }; eq([f(d, [["10:00", "10:20"]]), f(d, [["10:10", "10:20"]]), f({ ...d, gap: 0 }, [["10:00", "10:30"]])], [["09:00","10:30","11:00","11:30"], ["09:00","09:30","10:30","11:00","11:30"], ["09:00","09:30","10:30","11:00","11:30"]]);'],
      ["now", 'const { freeSlots: f } = need("src/slots.js"); const d = { opens: "08:00", closes: "11:00", length: 60, gap: 0, breaks: [] }; eq([f(d, [], "09:00"), f(d, [], "08:59"), f(d, [], "00:00")], [["10:00"], ["09:00","10:00"], ["08:00","09:00","10:00"]]);'],
      ["nothing given is changed", 'const { freeSlots: f } = need("src/slots.js"); const d = { opens: "09:00", closes: "12:00", length: 30, gap: 5, breaks: [["11:00", "11:10"], ["09:30", "10:00"]] }; const b = [["10:20", "10:30"]]; const w = JSON.stringify([d, b]); f(d, b); eq(JSON.stringify([d, b]), w);'],
      ["shifts may touch", 'const { clash } = need("src/week.js"); eq([clash(["09:00", "12:00"], ["12:00", "15:00"]), clash(["09:00", "12:01"], ["12:00", "15:00"])], [false, true]);'],
      ["has tests", 'if ((read("test/slots.test.js").match(/test\\(/g) ?? []).length < 2 && fs.readdirSync("test").length < 2) throw new Error("none"); eq(cp.spawnSync("node", ["--test"]).status, 0);'],
    ],
    solve: {
      "src/time.js": [["`${Math.floor(n / 60)}:", '`${String(Math.floor(n / 60)).padStart(2, "0")}:'], ["a[0] <= b[1] && b[0] <= a[1]", "a[0] < b[1] && b[0] < a[1]"]],
      "src/slots.js": `const { toMinutes, toText, overlap } = require("./time.js");

function freeSlots(day, bookings, now) {
  const breaks = day.breaks.map((b) => b.map(toMinutes));
  const taken = bookings.map(([from, to]) => [toMinutes(from) - day.gap, toMinutes(to) + day.gap]);
  const closes = toMinutes(day.closes);
  const found = [];
  let at = toMinutes(day.opens);
  while (at + day.length <= closes) {
    const slot = [at, at + day.length];
    const inWay = breaks.filter((b) => overlap(slot, b));
    if (inWay.length) {
      at = Math.max(...inWay.map((b) => b[1]));
      continue;
    }
    if (!taken.some((b) => overlap(slot, b)) && (now === undefined || at > toMinutes(now))) found.push(toText(at));
    at += day.length;
  }
  return found;
}
module.exports = { freeSlots };
`,
      "test/slots.test.js": test('const { freeSlots } = require("../src/slots.js");\nconst day = { opens: "10:00", closes: "11:00", length: 30, gap: 0, breaks: [] };\ntest("a short day", () => assert.deepEqual(freeSlots(day, []), ["10:00", "10:30"]));\ntest("now", () => assert.deepEqual(freeSlots(day, [], "10:00"), ["10:30"]));\n'),
    },
  },
];
