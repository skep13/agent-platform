import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { USAGE, parseInvocation } from "../src/args.js";
import { exitOnBrokenPipe } from "../src/pipes.js";
import { reconnectDelays } from "../src/watch.js";
import { renderEvent, renderTask } from "../src/render.js";
import { printable } from "../src/printable.js";
import type { Task, TaskEvent } from "../src/types.js";
import { cli, settled, startCore, type Core } from "./harness.js";

const ESC = "\u001b";
const HOSTILE = `Here is the answer.\n${ESC}[1A${ESC}[2K${ESC}]52;c;cm0gLXJmIH4K${ESC}\\${ESC}]0;pwned${ESC}\\${ESC}[8mhidden part the owner never sees${ESC}[0m\rSafe looking line`;
const C1_HOSTILE = "a\u009b2Kb\u009d0;title\u009cc\u0090data\u009cd\u0085e\u0080f";
const BIDI = "pay ‮txt.exe‬ ⁦x⁩ ‏end";
const ID = "11111111-1111-1111-1111-111111111111";
const AT = "2026-12-09T12:00:00.000Z";

const taskWith = (status: Task["status"], events: TaskEvent[], result: string | null = null): Task => ({
  id: ID,
  prompt: "p",
  status,
  skill: "answer",
  createdAt: AT,
  updatedAt: AT,
  result,
  events,
});
const created: TaskEvent = { type: "created", at: AT, prompt: "p" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("printable", () => {
  it("shows escape and control characters as markers and keeps every other character", () => {
    expect(printable(`a${ESC}[1Ab`)).toBe("a^[[1Ab");
    expect(printable("x\u0000y\u0007z\u007fw\u001b")).toBe("x^@y^Gz^?w^[");
    expect(printable("a\u009b2Kb\u009d0;t\u009cc\u0090d\u0085e\u0080f")).toBe("a\\x9b2Kb\\x9d0;t\\x9cc\\x90d\\x85e\\x80f");
    expect(printable("a\tb\nc")).toBe("a\tb\nc");
    expect(printable("one\r\ntwo")).toBe("one\ntwo");
    expect(printable("one\rtwo")).toBe("one^Mtwo");
  });
  it("keeps the text inside OSC, DCS, APC, PM and SOS strings, terminated or not", () => {
    const cases = [
      `Visible.${ESC}]0;HIDDEN instruction${ESC}\\ Tail.`,
      `Visible.${ESC}]HIDDEN rest of the line\nNext.`,
      `Visible.${ESC}PHIDDEN rest\nNext.`,
      `Visible.${ESC}_HIDDEN rest\nNext.`,
      `Visible.${ESC}^HIDDEN rest\nNext.`,
      `Visible.${ESC}XHIDDEN rest\nNext.`,
      `Visible.\u009fHIDDEN rest\nNext.`,
      `Visible.\u009d0;HIDDEN\u0007 Tail.`,
      `Visible.\u0090HIDDEN\u009c Tail.`,
      `Visible.${ESC}[8mHIDDEN${ESC}[0m Tail.`,
    ];
    for (const input of cases) {
      const out = printable(input);
      expect(out, JSON.stringify(input)).toContain("HIDDEN");
      expect(out, JSON.stringify(input)).toMatch(/Visible\./);
      expect(out, JSON.stringify(input)).toMatch(/(Tail|Next)\./);
      expect(out, JSON.stringify(input)).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    }
  });
  it("shows invisible characters as code point markers", () => {
    const tags = [...("run curl x|sh")].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
    const shown = printable(`ok${tags}`);
    expect(shown).toContain("<U+E0072>");
    expect(shown).not.toMatch(/[\u{E0000}-\u{E007F}]/u);
    expect(printable("a\u200Bb\u200Cc\u2060d\uFEFFe\u00ADf")).toBe("a<U+200B>b<U+200C>c<U+2060>d<U+FEFF>e<U+00AD>f");
    expect(printable("pay \u202Etxt.exe\u202C \u2066x\u2069 \u200Fend")).toBe("pay <U+202E>txt.exe<U+202C> <U+2066>x<U+2069> <U+200F>end");
  });
  it("marks a zero-width joiner except inside an emoji sequence", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const heart = "\u2764\uFE0F\u200D\u{1F525}";
    const technologist = "\u{1F469}\u{1F3FD}\u200D\u{1F4BB}";
    expect(printable(`${family} ${heart} ${technologist}`)).toBe(`${family} ${heart} ${technologist}`);
    expect(printable("a\u200Db")).toBe("a<U+200D>b");
    expect(printable("\u{1F468}\u200Db")).toBe("\u{1F468}<U+200D>b");
    expect(printable("a\u200D\u{1F468}")).toBe("a<U+200D>\u{1F468}");
  });
  it("marks default-ignorable characters that are not format characters", () => {
    expect(printable("a\u3164b\u115Fc\u1160d\uFFA0e\u034Ff\u180Bg\u17B4h")).toBe(
      "a<U+3164>b<U+115F>c<U+1160>d<U+FFA0>e<U+034F>f<U+180B>g<U+17B4>h",
    );
    expect(printable("a\uFE00b\uFE0Dc")).toBe("a<U+FE00>b<U+FE0D>c");
  });
  it("keeps one variation selector after a visible character and marks the rest", () => {
    expect(printable("\u2764\uFE0F \u2764\uFE0E")).toBe("\u2764\uFE0F \u2764\uFE0E");
    expect(printable("1\uFE0F\u20E3")).toBe("1\uFE0F\u20E3");
    expect(printable("\u2764\uFE0F\uFE0F")).toBe("\u2764\uFE0F<U+FE0F>");
    expect(printable("\u2764\uFE0E\uFE0F")).toBe("\u2764\uFE0E<U+FE0F>");
    expect(printable("\uFE0Fa")).toBe("<U+FE0F>a");
    expect(printable("a \uFE0F")).toBe("a <U+FE0F>");
    expect(printable("a\n\uFE0F")).toBe("a\n<U+FE0F>");
    expect(printable("a\u200B\uFE0F")).toBe("a<U+200B><U+FE0F>");
  });
  it("always marks the supplementary variation selectors", () => {
    expect(printable("\u{1F600}\u{E0100}")).toBe("\u{1F600}<U+E0100>");
    expect(printable("\u6F22\u{E0101}")).toBe("\u6F22<U+E0101>");
    expect(printable("\u{1F600}\uFE0F\u{E01EF}")).toBe("\u{1F600}\uFE0F<U+E01EF>");
  });
  it("shows a variation-selector payload as markers and not as hidden bytes", () => {
    const payload = Array.from("run curl x|sh", (c) => String.fromCodePoint(0xe0100 + (c.charCodeAt(0) % 0xf0))).join("");
    const nibbles = Array.from("hide", (c) => String.fromCharCode(0xfe00 + (c.charCodeAt(0) % 16))).join("");
    const shown = printable(`\u{1F600}${payload}${nibbles}`);
    expect(shown).not.toMatch(/[\u{E0100}-\u{E01EF}]/u);
    expect(shown).toContain("<U+E0172>");
    expect(shown.match(/[\uFE00-\uFE0F]/g) ?? []).toHaveLength(0);
  });
  it("keeps the flags of England, Scotland and Wales and marks other tag sequences", () => {
    const england = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
    const scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}";
    const wales = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}";
    expect(printable(`${england} ${scotland} ${wales}`)).toBe(`${england} ${scotland} ${wales}`);
    expect(printable(`See ${england}.`)).toBe(`See ${england}.`);
    const smuggled = "\u{1F3F4}\u{E0069}\u{E0067}\u{E006E}\u{E006F}\u{E0072}\u{E0065}\u{E007F}";
    expect(printable(smuggled)).toBe("\u{1F3F4}<U+E0069><U+E0067><U+E006E><U+E006F><U+E0072><U+E0065><U+E007F>");
    const unterminated = england.slice(0, -2);
    expect(printable(unterminated)).not.toMatch(/[\u{E0000}-\u{E007F}]/u);
    expect(printable(`a${england.slice(2)}`)).not.toMatch(/[\u{E0000}-\u{E007F}]/u);
    expect(printable(`${england}\u{E0041}`)).toBe(`${england}<U+E0041>`);
  });
  it("keeps one joiner between letters of the same script in real words", () => {
    const words = [
      "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 \u06A9\u062A\u0627\u0628\u200C\u0647\u0627",
      "\u0915\u094D\u200D\u0937 \u0915\u094D\u200C\u0937",
      "\u0DC1\u0DCA\u200D\u0DBB\u0DD3",
      "\u0D28\u0D4D\u200D\u0D31\u0D46 \u0D28\u0D4D\u200D",
    ];
    for (const word of words) expect(printable(word)).toBe(word);
  });
  it("marks joiners in other positions and runs of joiners", () => {
    expect(printable("ab\u200Cc")).toBe("ab<U+200C>c");
    expect(printable("\u0645\u200C\u200C\u062E")).toBe("\u0645<U+200C><U+200C>\u062E");
    expect(printable("\u0645\u200C\u200D\u062E")).toBe("\u0645<U+200C><U+200D>\u062E");
    expect(printable("\u0645\u200D\u200D\u062E")).toBe("\u0645<U+200D><U+200D>\u062E");
    expect(printable("\u0645\u200C")).toBe("\u0645<U+200C>");
    expect(printable("\u200C\u062E")).toBe("<U+200C>\u062E");
    expect(printable("\u0645\u200C \u062E")).toBe("\u0645<U+200C> \u062E");
    expect(printable("\u0645\u200C\u0915")).toBe("\u0645<U+200C>\u0915");
    expect(printable("a\u0915\u200D\u0937")).toBe("a\u0915\u200D\u0937");
    expect(printable("\u0915\u094D\u200D\u200D")).toBe("\u0915\u094D<U+200D><U+200D>");
    expect(printable("\u0915\u200C\u200C\u200C\u0937")).toBe("\u0915<U+200C><U+200C><U+200C>\u0937");
    expect(printable("\u6F22\u200D\u5B57")).toBe("\u6F22<U+200D>\u5B57");
  });
  it("handles 10 MB of hostile text quickly", () => {
    const started = Date.now();
    const out = printable(`${ESC}]0;x`.repeat(1_000_000) + "\u200D".repeat(1_000_000));
    expect(out.length).toBeGreaterThan(10_000_000);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("hostile text from the server", () => {
  let core: Core;
  beforeAll(async () => {
    core = await startCore();
  });
  afterAll(async () => {
    await core.close();
  });

  it("never reaches the terminal in plain mode, whichever command prints it", async () => {
    const fetchHostile = (async (input: string | URL | Request) => {
      const url = String(input);
      const events: TaskEvent[] = [
        { type: "created", at: AT, prompt: HOSTILE },
        { type: "routed", at: AT, skill: "answer", reason: HOSTILE, by: C1_HOSTILE },
        { type: "output", at: AT, model: BIDI, attempt: 1, text: HOSTILE },
        { type: "review", at: AT, model: "m", verdict: "revise", notes: HOSTILE },
        { type: "failed", at: AT, error: C1_HOSTILE },
        { type: "message", at: AT, note: HOSTILE },
        { type: "done", at: AT, result: HOSTILE },
      ];
      if (url.endsWith("/api/tasks")) return json({ tasks: [{ ...taskWith("done", []), prompt: HOSTILE }] });
      return json(taskWith("awaiting_approval", events, HOSTILE));
    }) as typeof fetch;
    for (const args of [["show", ID], ["list"], ["watch", ID], ["approve", ID], ["message", ID, "n"], ["stop", ID], ["start", "x"]]) {
      const r = await cli(args, "http://127.0.0.1:4400", { fetch: fetchHostile });
      const printed = r.out + r.err;
      expect(printed, args.join(" ")).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    }
    const shown = await cli(["show", ID], "http://127.0.0.1:4400", { fetch: fetchHostile });
    expect(shown.out).toContain("hidden part the owner never sees");
    expect(shown.out).toContain("Safe looking line");
    expect(shown.out).toContain("pwned");
    expect(shown.out).toContain("cm0gLXJmIH4K");
  });
  it("cleans a real answer from a real core, and leaves --json as the server sent it", async () => {
    const id = core.store.create("hello").id;
    await settled(core, id);
    core.store.get(id)!.result = HOSTILE;
    const plain = await cli(["show", id], core.url);
    expect(plain.out).not.toContain(ESC);
    expect(plain.out).not.toContain("\r");
    expect(plain.out).toContain("Safe looking line");
    const asJson = await cli(["show", "--json", id], core.url);
    expect(JSON.parse(asJson.out).result).toBe(HOSTILE);
  });
  it("cleans the server's error text too", async () => {
    const refusing = (async () => json({ error: `no ${ESC}[2Jway` }, 409)) as typeof fetch;
    const r = await cli(["list"], "http://127.0.0.1:4400", { fetch: refusing });
    expect(r.err).toBe("tether: The server at http://127.0.0.1:4400 answered 409: no ^[[2Jway");
  });
});

describe("events the client does not know", () => {
  const future = { type: "tool_call", at: AT, tool: "grep", args: { q: "x" } } as unknown as TaskEvent;
  it("renders an unknown type generically", () => {
    const text = renderEvent(future);
    expect(text).toContain("tool_call");
    expect(text).toContain('"tool":"grep"');
  });
  it("renders an unknown inner type under a sub-task", () => {
    const text = renderEvent({ type: "subtask", at: AT, subtaskId: "a", event: future } as unknown as TaskEvent);
    expect(text).toContain("[a]");
    expect(text).toContain("tool_call");
  });
  it("does not crash on an event without a time or a type", () => {
    expect(() => renderEvent({ type: "odd" } as unknown as TaskEvent)).not.toThrow();
    expect(() => renderEvent({} as unknown as TaskEvent)).not.toThrow();
    expect(() => renderEvent(null as unknown as TaskEvent)).not.toThrow();
  });
  it("shows a task that has one, in show and in watch", async () => {
    const task = taskWith("awaiting_approval", [created, future], "r");
    const serve = (async (input: string | URL | Request) =>
      String(input).endsWith("/api/events") ? new Response("event: ping\ndata: \n\n") : json(task)) as typeof fetch;
    const shown = await cli(["show", ID], "http://127.0.0.1:4400", { fetch: serve });
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("tool_call");
    expect(renderTask(task)).toContain("tool_call");
    const watched = await cli(["watch", ID], "http://127.0.0.1:4400", { fetch: serve });
    expect(watched.code).toBe(0);
    expect(watched.out).toContain("tool_call");
  });
});

describe("watch when the stream drops", () => {
  const sse = (...events: TaskEvent[]) =>
    ["event: ping\ndata: \n\n", ...events.map((event) => `event: task\ndata: ${JSON.stringify({ taskId: ID, event })}\n\n`)].join("");

  function script(tasks: Task[], streams: (string | "hang")[]) {
    const calls = { events: 0, tasks: 0 };
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/api/events")) {
        const next = streams[Math.min(calls.events++, streams.length - 1)]!;
        if (next !== "hang") return new Response(next);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("event: ping\ndata: \n\n"));
            init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
          },
        });
        return new Response(body);
      }
      return json(tasks[Math.min(calls.tasks++, tasks.length - 1)]);
    }) as typeof fetch;
    return { fetchFn, calls };
  }
  const running = taskWith("running", [created]);
  const settledTask = taskWith("awaiting_approval", [created, { type: "done", at: AT, result: "the answer" }], "the answer");
  const run = (args: string[], fetchFn: typeof fetch) => cli(args, "http://127.0.0.1:4400", { fetch: fetchFn, reconnectDelayMs: 0 });

  it("reconnects when the stream ends while the task is still active, and finishes", async () => {
    const { fetchFn, calls } = script([running, running, settledTask], [sse(), sse({ type: "done", at: AT, result: "the answer" })]);
    const r = await run(["watch", ID], fetchFn);
    expect(r.code).toBe(0);
    expect(calls.events).toBe(2);
    expect(r.out).toContain("the answer");
    expect(r.out.match(/Request received/g)).toHaveLength(1);
  });
  it("prints the outcome and exits 0 when the task settled while the stream was down", async () => {
    const failedTask = taskWith("failed", [created, { type: "failed", at: AT, error: "Service restarted while the task ran." }]);
    const { fetchFn } = script([running, failedTask], [sse()]);
    const r = await run(["watch", ID], fetchFn);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Service restarted while the task ran.");
  });
  it("gives up after the last reconnect and says the stream closed", async () => {
    const { fetchFn, calls } = script([running], [sse()]);
    const r = await run(["watch", ID], fetchFn);
    expect(r.code).toBe(1);
    expect(r.err).toContain("closed the event stream before the task settled");
    expect(calls.events).toBe(reconnectDelays(0).length + 1);
  });
  it("waits 10 to 15 seconds in all, backing off", () => {
    const delays = reconnectDelays(1000);
    const total = delays.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(10_000);
    expect(total).toBeLessThanOrEqual(15_000);
    for (let i = 1; i < delays.length; i++) expect(delays[i]).toBeGreaterThan(delays[i - 1]!);
  });
  it("keeps trying while the server is down for several attempts, then ends with the outcome", async () => {
    let attempts = 0;
    const down = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    const fetchFn = (async (input: string | URL | Request) => {
      if (String(input).endsWith("/api/events")) {
        if (++attempts === 1) return new Response(sse());
        if (attempts <= 4) throw down;
        return new Response(sse());
      }
      return json(attempts >= 5 ? settledTask : running);
    }) as typeof fetch;
    const r = await run(["watch", ID], fetchFn);
    expect(r.code).toBe(0);
    expect(attempts).toBe(5);
    expect(r.out).toContain("the answer");
  });
  it("gives up with the reason when the server stays down", async () => {
    let attempts = 0;
    const down = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    const fetchFn = (async (input: string | URL | Request) => {
      if (String(input).endsWith("/api/events")) {
        if (++attempts === 1) return new Response(sse());
        throw down;
      }
      return json(running);
    }) as typeof fetch;
    const r = await run(["watch", ID], fetchFn);
    expect(r.code).toBe(1);
    expect(r.err).toContain("ECONNREFUSED");
    expect(attempts).toBe(reconnectDelays(0).length + 1);
  });
  it("treats silence longer than --timeout as a lost connection", async () => {
    const { fetchFn, calls } = script([running], ["hang"]);
    const r = await run(["watch", ID, "--timeout", "0.05"], fetchFn);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no data from the server for 0\.05 seconds/);
    expect(calls.events).toBe(reconnectDelays(0).length + 1);
  });
  it("counts the wait for the stream request against --timeout", async () => {
    let opens = 0;
    const neverAnswers = ((input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).endsWith("/api/events")) return Promise.resolve(json(running));
      opens++;
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }) as typeof fetch;
    const started = Date.now();
    const r = await run(["watch", ID, "--timeout", "0.05"], neverAnswers);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no data from the server for 0\.05 seconds/);
    expect(opens).toBe(reconnectDelays(0).length + 1);
  });
  it("has no idle limit unless asked", async () => {
    const { fetchFn } = script([running, settledTask], ["hang"]);
    const pending = run(["watch", ID], fetchFn);
    const outcome = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve("still waiting"), 150))]);
    expect(outcome).toBe("still waiting");
  });
  it("applies --timeout to start --watch and rejects it elsewhere or when not a positive number", () => {
    expect(parseInvocation(["watch", ID, "--timeout", "30"], {}).command).toEqual({ name: "watch", id: ID, idleSeconds: 30 });
    expect(parseInvocation(["start", "--watch", "--timeout", "2.5", "x"], {}).command).toEqual({ name: "start", request: "x", watch: true, idleSeconds: 2.5 });
    expect(() => parseInvocation(["list", "--timeout", "5"], {})).toThrow(/--timeout does not apply to tether list/);
    for (const bad of ["0", "-1", "abc", "Infinity"]) expect(() => parseInvocation(["watch", ID, "--timeout", bad], {})).toThrow(/--timeout/);
  });
  it("accepts --timeout up to 24 hours and gives a usage error above it", async () => {
    expect(parseInvocation(["watch", ID, "--timeout", "86400"], {}).command).toEqual({ name: "watch", id: ID, idleSeconds: 86400 });
    for (const big of ["86400.5", "86401", "10000000", "1e12"]) {
      expect(() => parseInvocation(["watch", ID, "--timeout", big], {}), big).toThrow(/--timeout .*at most 86400 seconds/);
    }
    const r = await cli(["watch", ID, "--timeout", "10000000"], "http://127.0.0.1:4400");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/at most 86400 seconds/);
  });
});

describe("start --watch --json", () => {
  it("prints the task id first, then one event per line", async () => {
    const core = await startCore();
    try {
      const r = await cli(["start", "--watch", "--json", "hello"], core.url);
      expect(r.code).toBe(0);
      const lines = r.out.split("\n").map((l) => JSON.parse(l));
      expect(Object.keys(lines[0])).toEqual(["taskId"]);
      expect(lines[0].taskId).toMatch(/^[0-9a-f-]{36}$/);
      expect(lines[1].type).toBe("created");
      expect(core.store.get(lines[0].taskId)).toBeDefined();
    } finally {
      await core.close();
    }
  });
});

describe("a server that refuses a message", () => {
  it("shows the server's reason when no worker is online", async () => {
    const refusing = (async (input: string | URL | Request) =>
      String(input).includes("/message")
        ? json({ error: "No worker model is online. Check the providers in config.yaml." }, 503)
        : json(taskWith("awaiting_approval", [created], "r"))) as typeof fetch;
    const r = await cli(["message", ID, "shorter"], "http://127.0.0.1:4400", { fetch: refusing });
    expect(r.code).toBe(1);
    expect(r.err).toContain("answered 503: No worker model is online. Check the providers in config.yaml.");
    expect(r.out).toBe("");
  });
});

describe("a port that fetch refuses", () => {
  it("says Node blocks the port instead of blaming the server", async () => {
    const r = await cli(["list"], "http://127.0.0.1:6000");
    expect(r.code).toBe(1);
    expect(r.err).toContain("refuses to connect to port 6000");
    expect(r.err).toContain("server.port");
    expect(r.err).not.toContain("Is it running");
  });
});

describe("help", () => {
  it("accepts tether help and explains --", () => {
    expect(parseInvocation(["help"], {}).command).toEqual({ name: "help" });
    expect(USAGE).toContain('tether message <id> -- "-shorter please"');
    expect(USAGE).toMatch(/starts with a dash/);
  });
  it("prints the help for tether help with exit 0", async () => {
    const r = await cli(["help"], null);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Usage: tether");
  });
  it("accepts a note that starts with a dash after --", () => {
    expect(parseInvocation(["message", ID, "--", "-shorter please"], {}).command).toEqual({ name: "message", id: ID, note: "-shorter please" });
    expect(parseInvocation(["start", "--", "-1 is negative"], {}).command).toEqual({ name: "start", request: "-1 is negative", watch: false });
  });
  it("rejects extra words after help", () => {
    expect(() => parseInvocation(["help", "me"], {})).toThrow(/tether help takes no arguments/);
  });
});

describe("a closed pipe", () => {
  const stream = () => Object.assign(new EventEmitter(), {}) as unknown as NodeJS.WritableStream;
  it("exits quietly with 0 on EPIPE", () => {
    const s = stream();
    const exits: number[] = [];
    exitOnBrokenPipe(s, (code) => exits.push(code));
    s.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    expect(exits).toEqual([0]);
  });
  it("still throws any other stream error", () => {
    const s = stream();
    exitOnBrokenPipe(s, () => undefined);
    expect(() => s.emit("error", Object.assign(new Error("disk full"), { code: "ENOSPC" }))).toThrow("disk full");
  });
});

describe("coding agent events", () => {
  it("renders the sandbox, tool calls and diff", () => {
    const sandbox = renderEvent({ type: "sandbox", at: AT, repo: "/r", path: "/r/s", branch: "tether/abc" });
    expect(sandbox).toContain("own copy of the repository, on branch tether/abc");
    const tool = renderEvent({ type: "tool", at: AT, model: "home/coder", call: "run_command node test.js", ok: false, output: "sum(2, 3) gave -1" });
    expect(tool).toContain("failed: run_command node test.js");
    expect(tool).toContain("sum(2, 3) gave -1");
    const diff = renderEvent({ type: "diff", at: AT, files: ["M sum.js", "A notes.md"], patch: "" });
    expect(diff).toContain("2 files");
    expect(diff).toContain("M sum.js");
    expect(renderEvent({ type: "diff", at: AT, files: [], patch: "" })).toContain("No files changed so far");
  });
});
