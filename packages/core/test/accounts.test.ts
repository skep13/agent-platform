import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accountPrompt, Accounts, chatgptModels, claudeModelsIn, KINDS, turnArgs, type AccountId } from "../src/accounts.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { Registry } from "../src/registry.js";

const SAID: Record<AccountId, string> = { claude: '{"loggedIn": true, "subscriptionType": "pro"}', chatgpt: "Logged in using ChatGPT", github: "github.com\n  ✓ Logged in to github.com account ada (keyring)" };
const temp = (name: string) => mkdtempSync(join(tmpdir(), `annex-${name}-`));

describe("whether an account is signed in", () => {
  it("is read from what each program says", () => {
    expect(KINDS.claude.read(SAID.claude, true)).toEqual({ signedIn: true, as: "Pro plan" });
    expect(KINDS.claude.read('{"loggedIn": false}', false)).toEqual({ signedIn: false });
    expect(KINDS.chatgpt.read(SAID.chatgpt, true)).toEqual({ signedIn: true });
    expect(KINDS.chatgpt.read("Not logged in", false)).toEqual({ signedIn: false });
    expect(KINDS.github.read(SAID.github, true)).toEqual({ signedIn: true, as: "ada" });
    expect(KINDS.github.read("You are not logged into any GitHub hosts.", false)).toEqual({ signedIn: false });
  });

  it("shows up after signing in, with the account's models", async () => {
    let signedIn = false;
    let listed = 0;
    let claude: { name: string; title?: string }[] | null = null;
    const accounts = new Accounts(async (file) => ({ said: signedIn ? SAID[file as AccountId] : "Not logged in", isOk: signedIn }), (id) => id, () => [{ name: "gpt-a", efforts: ["low"] }, { name: "gpt-b" }], async () => (listed++, claude));
    await accounts.check();
    expect(accounts.view().every((a) => a.installed && !a.signedIn)).toBe(true);
    expect(accounts.models()).toEqual([]);
    signedIn = true;
    (accounts as unknown as { checkedAt: number }).checkedAt = 1;
    await accounts.check();
    expect(accounts.view().map((a) => [a.id, a.signedIn, a.models])).toEqual([["claude", true, 3], ["chatgpt", true, 2], ["github", true, 0]]);
    expect(accounts.models().map((m) => m.id)).toEqual(["claude/opus", "claude/sonnet", "claude/haiku", "chatgpt/gpt-a", "chatgpt/gpt-b"]);
    expect(accounts.models().find((m) => m.id === "chatgpt/gpt-a")).toMatchObject({ efforts: ["low"], online: true });
    claude = [{ name: "opus", title: "Opus 5" }, { name: "claude-opus-4" }];
    const again = () => (((accounts as unknown as { checkedAt: number }).checkedAt = 1), accounts.check());
    await again();
    expect(accounts.models().slice(0, 2)).toMatchObject([{ id: "claude/opus", title: "Opus 5" }, { id: "claude/claude-opus-4" }]);
    const before = listed;
    await again();
    expect(listed).toBe(before);
  });

  it("takes only listed, plain names from ChatGPT's list", () => {
    const home = temp("codex");
    writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-a", visibility: "list", supported_reasoning_levels: [{ effort: "xhigh" }, { effort: "ultra" }, { effort: "low" }] }, { slug: "gpt-b", visibility: "hide" }, { slug: "--bad flag", visibility: "list" }] }));
    expect(chatgptModels(home)).toEqual([{ name: "gpt-a", efforts: ["low", "xhigh"] }]);
    expect(chatgptModels(join(home, "none"))).toEqual([]);
  });
});

describe("Claude Code's list of models", () => {
  const said = (models: unknown) => JSON.stringify({ type: "control_response", response: { subtype: "success", response: { models } } });

  it("gives exact versions, their levels, and which are older", () => {
    expect(claudeModelsIn(said([
      { value: "default", displayName: "Default" },
      { value: "opus", displayName: "Opus 5.6", supportedEffortLevels: ["low", "max", "later"] },
      { value: "claude-haiku-4-5", displayName: "Haiku 4.5", overflow: true },
      { value: "--bad flag" },
      null,
    ]))).toEqual([{ name: "opus", title: "Opus 5.6", efforts: ["low", "max"] }, { name: "claude-haiku-4-5", title: "Haiku 4.5", isOlder: true }]);
  });

  it("is not taken from anything else it says", () => {
    for (const line of ["", "hello", "null", '{"type":"system"}', said("x")]) expect(claudeModelsIn(line)).toBeNull();
  });
});

describe("a turn by an account", () => {
  it("thinks as hard as the owner chose, and is told nothing when they didn't", () => {
    expect(turnArgs("claude", "opus", "edit", "s-1", "max").join(" ")).toContain("--model opus --effort max --resume s-1");
    expect(turnArgs("claude", "opus", "edit").join(" ")).not.toContain("--effort");
  });

  it("may do no more than the chat's mode allows", () => {
    expect(turnArgs("claude", "opus", "read").join(" ")).toContain("--permission-mode plan");
    expect(turnArgs("claude", "opus", "edit").join(" ")).toContain("--permission-mode acceptEdits");
    for (const may of ["read", "edit", "auto"] as const) expect([...turnArgs("claude", "opus", may), ...turnArgs("chatgpt", "x", may)].join(" ")).not.toMatch(/dangerously|bypass/);
  });

  it("is told what was said before", () => {
    const prompt = accountPrompt([{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }], "And now?");
    expect(prompt).toBe("Earlier in this chat:\nOwner: Hi\n\nYou: Hello\n\nThe owner now says:\nAnd now?");
  });

  it.skipIf(process.platform === "win32")("works in the chat's copy, and only for the owner", async () => {
    const dir = temp("account");
    writeFileSync(join(dir, "a.txt"), "a\n");
    for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start"]]) execFileSync("git", args, { cwd: dir });
    const program = join(temp("bin"), "claude");
    writeFileSync(program, `#!/bin/sh\nread -r line\necho changed > a.txt\necho '{"type":"result","is_error":false,"result":"I changed it."}'\n`);
    chmodSync(program, 0o755);
    const accounts = new Accounts(async () => ({ said: SAID.claude, isOk: true }), (id) => (id === "claude" ? program : null), undefined, async () => null);
    await accounts.check();
    const home = temp("account-home");
    const registry = new Registry(normalizeConfig({ providers: [], models: {} }), async () => [], () => accounts.models());
    const chats = new ChatService({ registry, accounts, turn: async () => ({ content: "", toolCalls: [] }), home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => dir });
    await expect(chats.create({ repo: dir })).rejects.toThrow(/No model|No worker/);
    const { id } = await chats.create({ repo: dir, model: "claude/sonnet" });
    // Opened while it works, the message is in the events and not in what was said before.
    const midway: unknown[] = [];
    const stop = await chats.subscribe(id, 0, (_seq, e) => void (e.type === "user" && chats.get(id).then((v) => midway.push(v.messages, v.chat.status))));
    expect(await chats.ask(id, "Change a.txt")).toBe("I changed it.");
    stop();
    expect(midway).toEqual([[], "running"]);
    expect((await chats.get(id)).messages.map((m) => m.text)).toEqual(["Change a.txt", "I changed it."]);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a\n");
    expect((await chats.diff(id)).files).toEqual(["M a.txt"]);
    await expect(chats.compact(id)).rejects.toThrow("by themselves");
    // After a restart, before anything has looked at the accounts, the chat keeps its model. Signed out, it says so.
    const restarted = async (said: string) => {
      const fresh = new Accounts(async () => ({ said, isOk: true }), (known) => (known === "claude" ? program : null), undefined, async () => null);
      const again = new ChatService({ registry: new Registry(normalizeConfig({ providers: [], models: {} }), async () => [], () => fresh.models()), accounts: fresh, turn: async () => ({ content: "", toolCalls: [] }), home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => dir });
      const notices: string[] = [];
      await again.subscribe(id, 0, (_seq, e) => void (e.type === "notice" && notices.push(e.text)));
      return { model: again.list().find((c) => c.id === id)?.model, notices: notices.join() };
    };
    expect((await restarted(SAID.claude)).model).toBe("claude/sonnet");
    expect(await restarted('{"loggedIn": false}')).toMatchObject({ model: null, notices: expect.stringContaining("not signed in any more") });
    await expect(chats.ask(id, "Again", "drew")).rejects.toThrow("Only the owner");
    (chats as unknown as { markTokenTouched(l: unknown): void }).markTokenTouched(await (chats as unknown as { open(id: string): Promise<unknown> }).open(id));
    await expect(chats.ask(id, "And now?")).rejects.toThrow("nobody else has written in");
  });

  /** A stand-in for the real program: says each line, after it has heard one when the line before was a question. */
  function speaks(id: AccountId, script: string): Accounts {
    const program = join(temp("speaks"), "program");
    writeFileSync(program, `#!${process.execPath}\nconst out = (m) => console.log(JSON.stringify(m)); const heard = [];\nrequire("readline").createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l); heard.push(m); (${script})(m, out, heard); });\n`);
    chmodSync(program, 0o755);
    return new Accounts(async () => ({ said: SAID[id], isOk: true }), (known) => (known === id ? program : null), () => [{ name: "gpt-a" }], async () => null);
  }

  const CLAUDE = `(m, out) => {
    if (m.type === "user") {
      out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "thinking" } } });
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "It wants a push." } } });
      out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Let me " } } });
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "push." } } });
      out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "git push" } }] } });
      out({ type: "control_request", request_id: "r", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git push" }, description: "Push it" } });
    } else {
      const yes = m.response.response.behavior === "allow";
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: yes ? "pushed" : m.response.response.message, is_error: !yes }] } });
      out({ type: "result", is_error: false, result: yes ? "Pushed." : "Not pushed." });
    }
  }`;
  const CHATGPT = `(m, out, heard) => {
    if (m.method === "initialize") out({ id: m.id, result: {} });
    if (m.method === "thread/start") out({ id: m.id, result: { thread: { id: "th" } } });
    if (m.method === "turn/start") {
      out({ method: "item/started", params: { item: { type: "reasoning", id: "r" } } });
      if (m.params.summary) out({ method: "item/reasoning/summaryTextDelta", params: { itemId: "r", summaryIndex: 0, delta: "It wants a push." } });
      out({ method: "item/agentMessage/delta", params: { itemId: "a", delta: "Let me " } });
      out({ method: "item/agentMessage/delta", params: { itemId: "a", delta: "push." } });
      out({ id: 90, method: "item/commandExecution/requestApproval", params: { command: "git push", reason: "Push it" } });
    }
    if (m.id === 90) {
      const yes = m.result.decision === "accept";
      const limits = heard.find((h) => h.method === "thread/start").params;
      out({ method: "item/completed", params: { item: { type: "commandExecution", command: "git push", status: yes ? "completed" : "declined", exitCode: yes ? 0 : null, aggregatedOutput: yes ? "pushed" : "no" } } });
      out({ method: "item/completed", params: { item: { type: "agentMessage", text: (yes ? "Pushed." : "Not pushed.") + " " + limits.sandbox + " " + limits.approvalPolicy + " " + limits.approvalsReviewer } } });
      out({ method: "turn/completed", params: { turn: { status: "completed" } } });
    }
  }`;

  it.skipIf(process.platform === "win32").each([["claude", CLAUDE, ""], ["chatgpt", CHATGPT, " workspace-write on-request user"]] as const)("%s writes live, and a command waits for the owner's answer", async (id, script, limits) => {
    const accounts = speaks(id, script);
    await accounts.check();
    const run = async (yes: boolean | undefined, may: "read" | "edit") => {
      const pieces: string[] = [];
      const steps: unknown[] = [];
      const asked: unknown[] = [];
      const thoughts: string[] = [];
      const answer = await accounts.run(accounts.models()[0]!, { prompt: "Push", cwd: temp("cwd"), may, signal: new AbortController().signal, onText: (t) => pieces.push(t), onThinking: (t) => thoughts.push(t), onStep: (s) => steps.push(s), ...(yes === undefined ? {} : { approve: async (r) => (asked.push(r), yes) }) });
      return { pieces, thoughts, steps, asked, answer };
    };
    const allowed = await run(true, "edit");
    expect(allowed.pieces).toEqual(["Let me ", "push."]);
    // An empty piece first: it has begun to think.
    expect(allowed.thoughts).toEqual(["", "It wants a push."]);
    expect(allowed.asked).toEqual([{ command: "git push", reason: expect.stringContaining("Push it") }]);
    expect(allowed.steps).toEqual([{ call: "git push", ok: true, output: "pushed", did: { tool: "run_command", args: { command: "git push" } } }]);
    expect(allowed.answer).toBe(`Pushed.${limits}`);
    expect((await run(false, "edit")).steps).toEqual([{ call: "git push", ok: false, output: expect.any(String) }]);
    expect((await run(undefined, "edit")).answer).toMatch(/^Not pushed/);
    // Read only never asks and never allows.
    expect(await run(true, "read")).toMatchObject({ asked: [], answer: expect.stringMatching(/^Not pushed/) });
  });

  it.skipIf(process.platform === "win32")("chatgpt goes on in its session, thinks more for code, and answers what came too late", async () => {
    const accounts = speaks("chatgpt", `(m, out, heard) => {
      if (m.method === "initialize") out({ id: m.id, result: {} });
      if (m.method === "thread/resume" && m.params.threadId === "gone") return out({ id: m.id, error: { message: "no rollout found for thread id gone" } });
      if (m.method === "thread/start" || m.method === "thread/resume") out({ id: m.id, result: { thread: { id: m.params.threadId || "new" }, reasoningEffort: "low" } });
      if (m.method === "turn/steer") {
        out({ id: m.id, error: { message: "no active turn" } });
        out({ method: "turn/completed", params: { turn: { status: "completed" } } });
      }
      if (m.method === "turn/start") {
        const turns = heard.filter((h) => h.method === "turn/start");
        out({ id: m.id, result: { turn: { id: "t" + turns.length } } });
        out({ method: "item/completed", params: { item: { type: "agentMessage", text: turns.map((t) => t.params.threadId + ":" + (t.params.effort || "own") + ":" + t.params.input[0].text).join(" ") } } });
        if (turns.length > 1 || !m.params.input[0].text.endsWith("wait")) out({ method: "turn/completed", params: { turn: { status: "completed" } } });
      }
    }`);
    await accounts.check();
    const run = (more: object) => accounts.run(accounts.models()[0]!, { prompt: "all of it", cwd: temp("cwd"), may: "edit", signal: new AbortController().signal, onText: () => undefined, ...more });
    expect(await run({})).toBe("new:medium:all of it");
    expect(await run({ isCode: true, resume: { session: "th", prompt: "only new" } })).toBe("th:high:only new");
    const strong = { ...accounts.models()[0]!, name: "chatgpt/gpt-6.3-astra" };
    expect(await accounts.run(strong, { prompt: "code", cwd: temp("cwd"), may: "auto", isCode: true, signal: new AbortController().signal, onText: () => undefined })).toBe("new:medium:code");
    expect(await run({ resume: { session: "gone", prompt: "only new" } })).toBe("new:medium:all of it");
    expect(await run({ prompt: "wait", onSteer: (steer: (text: string) => boolean) => steer("late") })).toBe("new:medium:wait new:own:late");
  });

  it.skipIf(process.platform === "win32")("chatgpt is told that its sandbox cut a command off, not when the owner let it out or it only reads", async () => {
    const accounts = speaks("chatgpt", `(m, out, heard) => {
      if (m.method === "initialize") out({ id: m.id, result: {} });
      if (m.method === "thread/start") out({ id: m.id, result: { thread: { id: "th" } } });
      const failed = (id, command, exitCode) => out({ method: "item/completed", params: { item: { id, type: "commandExecution", command, status: "failed", exitCode, aggregatedOutput: "" } } });
      if (m.method === "turn/start") {
        out({ id: m.id, result: { turn: { id: "t" } } });
        if (m.params.input[0].text === "outside") return out({ id: 50, method: "item/commandExecution/requestApproval", params: { itemId: "a", command: "curl x" } });
        failed("a", "false", 1);
        out({ method: "item/completed", params: { item: { id: "b", type: "commandExecution", command: "/bin/zsh -lc x", status: "failed", exitCode: 255, aggregatedOutput: "Command denied by sandbox" } } });
        if (m.params.input[0].text === "again") for (const id of ["c", "d", "e", "f"]) failed(id, "curl -s http://lamp", 7);
      }
      if (m.id === 50) failed("a", "curl x", 7);
      if (m.method === "turn/start" || m.id === 50) setTimeout(() => {
        out({ method: "item/completed", params: { item: { type: "agentMessage", text: String(heard.filter((h) => h.method === "turn/steer").length) } } });
        out({ method: "turn/completed", params: { turn: { status: "completed" } } });
      }, 100);
    }`);
    await accounts.check();
    const hints = (prompt: string, may: "read" | "edit") => accounts.run(accounts.models()[0]!, { prompt, cwd: temp("cwd"), may, signal: new AbortController().signal, onText: () => undefined, approve: async () => true });
    expect(await hints("inside", "edit")).toBe("1");
    expect(await hints("again", "edit")).toBe("3");
    expect(await hints("outside", "edit")).toBe("0");
    expect(await hints("inside", "read")).toBe("0");
  });

  const CLAUDE_TOOLS = `(m, out) => {
    const ask = (id, message) => out({ type: "control_request", request_id: id, request: { subtype: "mcp_message", server_name: "oriel", message } });
    const reply = m.type === "control_response" ? m.response.response.mcp_response : null;
    if (m.type === "user") ask("list", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    if (reply?.id === 1) ask("call", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: reply.result.tools[0].name, arguments: { note: "Likes tea" } } });
    if (reply?.id === 2) ask("odd", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nothing" } });
    if (reply?.id === 3) out({ type: "result", is_error: false, result: String(reply.result.isError) });
  }`;
  const CHATGPT_TOOLS = `(m, out, heard) => {
    if (m.method === "initialize") out({ id: m.id, result: {} });
    if (m.method === "thread/start") out({ id: m.id, result: { thread: { id: "th" } } });
    if (m.method === "turn/start") out({ id: 90, method: "item/tool/call", params: { tool: heard.find((h) => h.method === "thread/start").params.dynamicTools[0].name, arguments: { note: "Likes tea" } } });
    if (m.id === 90) out({ id: 91, method: "item/tool/call", params: { tool: "nothing", arguments: {} } });
    if (m.id === 91) {
      out({ method: "item/completed", params: { item: { type: "agentMessage", text: String(!m.result.success) } } });
      out({ method: "turn/completed", params: { turn: { status: "completed" } } });
    }
  }`;

  it.skipIf(process.platform === "win32").each([["claude", CLAUDE_TOOLS], ["chatgpt", CHATGPT_TOOLS]] as const)("%s can use Oriel's own tools, and no others by that way", async (id, script) => {
    const accounts = speaks(id, script);
    await accounts.check();
    const used: unknown[] = [];
    const tools = [{ spec: { name: "remember", description: "Save a fact.", parameters: { type: "object", properties: { note: { type: "string" } } } }, run: async (args: Record<string, unknown>) => (used.push(args), { ok: true, output: "Remembered." }) }];
    expect(await accounts.run(accounts.models()[0]!, { prompt: "Remember I like tea", tools, cwd: temp("cwd"), may: "read", signal: new AbortController().signal, onText: () => undefined })).toBe("true");
    expect(used).toEqual([{ note: "Likes tea" }]);
  });

  it.skipIf(process.platform === "win32")("says so when the program stops early, and stops with the chat", async () => {
    const turn = { prompt: "x", cwd: temp("cwd"), may: "edit" as const, signal: new AbortController().signal, onText: () => undefined };
    const broken = speaks("claude", `() => { console.error("limit reached"); process.exit(1); }`);
    await broken.check();
    await expect(broken.run(broken.models()[0]!, turn)).rejects.toThrow("limit reached");
    const slow = speaks("claude", "() => setInterval(() => undefined, 1000)");
    await slow.check();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    await expect(slow.run(slow.models()[0]!, { ...turn, signal: stop.signal })).rejects.toThrow("Stopped.");
  });

  describe.skipIf(process.platform === "win32")("goes on in one session", () => {
    /** Keeps what it was started with and told, one line each, in a file beside it. Its session is gone when "gone" exists. */
    const SESSION = `(m, out) => {
      const fs = require("fs"), log = __filename + ".log", at = process.argv.indexOf("--resume");
      if (m.type === "control_request") return fs.appendFileSync(log, JSON.stringify({ resume: at > 0 ? process.argv[at + 1] : null, system: m.request.appendSystemPrompt }) + "\\n");
      if (at > 0 && fs.existsSync(__filename + ".gone")) return out({ type: "result", is_error: true, errors: ["No conversation found with session ID: x"] });
      const said = m.message.content;
      fs.appendFileSync(log, JSON.stringify({ said }) + "\\n");
      if (!globalThis.begun) { globalThis.begun = true; out({ type: "system", subtype: "init", session_id: "s-1" }); }
      const answer = () => { out({ type: "user", isReplay: true, message: { content: said } }); out({ type: "result", is_error: false, result: "Heard: " + said.split("\\n").pop() }); };
      if (said.endsWith("fail")) return out({ type: "result", is_error: true, result: "limit reached" });
      said.endsWith("slow") ? setTimeout(answer, 400) : answer();
    }`;

    async function chat() {
      const dir = temp("session");
      writeFileSync(join(dir, "CLAUDE.md"), "Use tabs.\n");
      for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start"]]) execFileSync("git", args, { cwd: dir });
      const accounts = speaks("claude", SESSION);
      await accounts.check();
      const program = (accounts as unknown as { find(id: string): string }).find("claude");
      const home = temp("session-home");
      const registry = new Registry(normalizeConfig({ providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/m": { roles: ["worker"], skills: ["code"], score: 0.9 } } }), async () => ["m"], () => accounts.models());
      await registry.refresh();
      const make = () => new ChatService({ registry, accounts, turn: async () => ({ content: "From the other model.", toolCalls: [] }), home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => dir });
      const chats = make();
      const { id } = await chats.create({ repo: dir, model: "claude/sonnet" });
      const log = () => readFileSync(`${program}.log`, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { resume?: string | null; system?: string; said?: string });
      return { chats, id, log, make, gone: () => writeFileSync(`${program}.gone`, "") };
    }

    it("sends only what is new, also after a restart, and always the project's instructions", async () => {
      const { chats, id, log, make } = await chat();
      await chats.ask(id, "one");
      await chats.ask(id, "two");
      expect(await make().ask(id, "three")).toBe("Heard: three");
      expect(log().filter((l) => l.said).map((l) => l.said)).toEqual(["one", "two", "three"]);
      expect(log().filter((l) => l.system).map((l) => l.resume)).toEqual([null, "s-1", "s-1"]);
      for (const l of log().filter((x) => x.system)) expect(l.system).toContain("Use tabs.");
    });

    it("hears what another model said in between, and what failed", async () => {
      const { chats, id, log } = await chat();
      await chats.ask(id, "one");
      await chats.setModel(id, "home/m");
      await chats.ask(id, "asked the other");
      await chats.setModel(id, "claude/sonnet");
      await expect(chats.ask(id, "now fail")).rejects.toThrow("limit reached");
      await chats.ask(id, "again");
      const [failed, last] = log().filter((l) => l.said).slice(-2).map((l) => l.said!);
      expect(failed).toContain("asked the other");
      expect(failed).toContain("From the other model.");
      expect(failed).not.toContain("Owner: one");
      expect(last).toContain("now fail");
    });

    it("starts a new session with all of it when the old one is gone", async () => {
      const { chats, id, log, gone } = await chat();
      await chats.ask(id, "one");
      gone();
      expect(await chats.ask(id, "two")).toBe("Heard: two");
      expect(log().at(-1)!.said).toContain("Owner: one\n\nYou: Heard: one");
      expect(log().filter((l) => l.system).map((l) => l.resume)).toEqual([null, "s-1", null]);
    });

    it("passes on a message while it works, and answers one that came late", async () => {
      const { chats, id, log } = await chat();
      const answer = chats.ask(id, "be slow");
      await new Promise((r) => setTimeout(r, 250));
      await chats.send(id, "and this", undefined, undefined, true);
      expect(await answer).toBe("Heard: and this\n\nHeard: be slow");
      expect(log().filter((l) => l.said).map((l) => l.said)).toEqual(["be slow", "and this"]);
      await chats.ask(id, "next");
      expect(log().at(-1)!.said).toBe("next");
    });

    it("is told when it may do more or less than before", async () => {
      const { chats, id, log } = await chat();
      await chats.setMode(id, "plan");
      await chats.ask(id, "one");
      await chats.setMode(id, "build");
      await chats.ask(id, "two");
      await chats.ask(id, "three");
      const said = log().filter((l) => l.said).map((l) => l.said!);
      expect(said[1]).toMatch(/^\(The owner changed what you may do.*You can change files here/);
      expect(said[2]).toBe("three");
    });

    it("keeps how hard to think, also after a restart, and uses it only for a model that has that level", async () => {
      const { chats, id, make } = await chat();
      const given: (string | undefined)[] = [];
      const model = (chats as unknown as { live: Map<string, { model: { efforts?: string[] } }> }).live.get(id)!.model;
      const accounts = (chats as unknown as { deps: { accounts: { run: unknown } } }).deps.accounts;
      accounts.run = async (_: unknown, turn: { effort?: string }) => (given.push(turn.effort), "Done.");
      await chats.setEffort(id, "max");
      model.efforts = ["low"];
      await chats.ask(id, "one");
      model.efforts = ["low", "max"];
      await chats.ask(id, "two");
      expect(given).toEqual([undefined, "max"]);
      expect((await make().get(id)).chat.effort).toBe("max");
      await chats.setEffort(id, null);
      await chats.ask(id, "three");
      expect(given.at(-1)).toBeUndefined();
      expect((await make().get(id)).chat.effort).toBeUndefined();
    });

    it("keeps the list of steps, and says at the end what was seen to happen", async () => {
      const { chats, id, make } = await chat();
      const accounts = (chats as unknown as { deps: { accounts: { run: unknown } } }).deps.accounts;
      type Turn = { cwd: string; tools: { spec: { name: string }; run(args: unknown): Promise<unknown> }[]; onStep(s: unknown): void };
      const list = (turn: Turn, status: string) => turn.tools.find((t) => t.spec.name === "todo_write")!.run({ items: [{ text: "Change it", status }] });
      accounts.run = async (_: unknown, turn: Turn) => {
        await list(turn, "doing");
        writeFileSync(join(turn.cwd, "new.ts"), "export {};\n");
        turn.onStep({ call: "npm test", ok: true, output: "", did: { tool: "run_command", args: { command: "npm test" } } });
        await list(turn, "done");
        return "Done.";
      };
      const events: { type: string; facts?: { parts: string[] }; items?: unknown[] }[] = [];
      await chats.subscribe(id, 0, (_seq, e) => void events.push(e as never));
      await chats.ask(id, "one");
      expect(events.find((e) => e.type === "done")!.facts!.parts.slice(0, 3)).toEqual(["1 file changed", "npm test passed", "all 1 step done"]);
      expect((await make().get(id)).chat).toMatchObject({ last: { isOpen: false }, todos: [{ status: "done" }] });
      expect((await chats.diff(id)).proof?.lines.join()).toContain("npm test");
      accounts.run = async () => "Hello.";
      await chats.ask(id, "two");
      expect((await chats.get(id)).chat).toMatchObject({ todos: [] });
      expect((await chats.get(id)).chat.last).toBeUndefined();
    });

    it("forgets the session when the chat is cleared", async () => {
      const { chats, id, log } = await chat();
      await chats.ask(id, "one");
      await chats.clear(id);
      await chats.ask(id, "two");
      expect(log().filter((l) => l.system).at(-1)!.resume).toBeNull();
      expect(log().at(-1)!.said).toBe("two");
    });
  });
});
