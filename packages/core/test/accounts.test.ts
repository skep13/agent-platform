import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accountPrompt, Accounts, chatgptModels, KINDS, turnArgs, type AccountId } from "../src/accounts.js";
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
    const accounts = new Accounts(async (file) => ({ said: signedIn ? SAID[file as AccountId] : "Not logged in", isOk: signedIn }), (id) => id, () => ["gpt-a", "gpt-b"]);
    await accounts.check();
    expect(accounts.view().every((a) => a.installed && !a.signedIn)).toBe(true);
    expect(accounts.models()).toEqual([]);
    signedIn = true;
    (accounts as unknown as { checkedAt: number }).checkedAt = 1;
    await accounts.check();
    expect(accounts.view().map((a) => [a.id, a.signedIn, a.models])).toEqual([["claude", true, 3], ["chatgpt", true, 2], ["github", true, 0]]);
    expect(accounts.models().map((m) => m.id)).toEqual(["claude/opus", "claude/sonnet", "claude/haiku", "chatgpt/gpt-a", "chatgpt/gpt-b"]);
  });

  it("takes only listed, plain names from ChatGPT's list", () => {
    const home = temp("codex");
    writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-a", visibility: "list" }, { slug: "gpt-b", visibility: "hide" }, { slug: "--bad flag", visibility: "list" }] }));
    expect(chatgptModels(home)).toEqual(["gpt-a"]);
    expect(chatgptModels(join(home, "none"))).toEqual([]);
  });
});

describe("a turn by an account", () => {
  it("may do no more than the chat's mode allows", () => {
    expect(turnArgs("claude", "opus", "read").join(" ")).toContain("--permission-mode plan");
    expect(turnArgs("claude", "opus", "edit").join(" ")).toContain("--permission-mode acceptEdits");
    for (const may of ["read", "edit", "auto"] as const) expect([...turnArgs("claude", "opus", may), ...turnArgs("chatgpt", "x", may)].join(" ")).not.toMatch(/dangerously|bypass/);
  });

  it("is told what was said before", () => {
    const prompt = accountPrompt("You are Oriel.", [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }], "And now?");
    expect(prompt).toBe("You are Oriel.\n\nEarlier in this chat:\nOwner: Hi\n\nYou: Hello\n\nThe owner now says:\nAnd now?");
  });

  it.skipIf(process.platform === "win32")("works in the chat's copy, and only for the owner", async () => {
    const dir = temp("account");
    writeFileSync(join(dir, "a.txt"), "a\n");
    for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start"]]) execFileSync("git", args, { cwd: dir });
    const program = join(temp("bin"), "claude");
    writeFileSync(program, `#!/bin/sh\nread -r line\necho changed > a.txt\necho '{"type":"result","is_error":false,"result":"I changed it."}'\n`);
    chmodSync(program, 0o755);
    const accounts = new Accounts(async () => ({ said: SAID.claude, isOk: true }), (id) => (id === "claude" ? program : null));
    await accounts.check();
    const home = temp("account-home");
    const registry = new Registry(normalizeConfig({ providers: [], models: {} }), async () => [], () => accounts.models());
    const chats = new ChatService({ registry, accounts, turn: async () => ({ content: "", toolCalls: [] }), home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => dir });
    await expect(chats.create({ repo: dir })).rejects.toThrow(/No model|No worker/);
    const { id } = await chats.create({ repo: dir, model: "claude/sonnet" });
    expect(await chats.ask(id, "Change a.txt")).toBe("I changed it.");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a\n");
    expect((await chats.diff(id)).files).toEqual(["M a.txt"]);
    await expect(chats.compact(id)).rejects.toThrow("by themselves");
    // After a restart, before anything has looked at the accounts, the chat keeps its model. Signed out, it says so.
    const restarted = async (said: string) => {
      const fresh = new Accounts(async () => ({ said, isOk: true }), (known) => (known === "claude" ? program : null));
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
    return new Accounts(async () => ({ said: SAID[id], isOk: true }), (known) => (known === id ? program : null), () => ["gpt-a"]);
  }

  const CLAUDE = `(m, out) => {
    if (m.type === "user") {
      out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Let me " } } });
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "push." } } });
      out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "git push" } }] } });
      out({ type: "control_request", request_id: "r", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git push" }, description: "Push it" } });
    } else {
      const yes = m.response.response.behavior === "allow";
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: yes ? "pushed" : "no", is_error: !yes }] } });
      out({ type: "result", is_error: false, result: yes ? "Pushed." : "Not pushed." });
    }
  }`;
  const CHATGPT = `(m, out, heard) => {
    if (m.method === "initialize") out({ id: m.id, result: {} });
    if (m.method === "thread/start") out({ id: m.id, result: { thread: { id: "th" } } });
    if (m.method === "turn/start") {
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
      const answer = await accounts.run(accounts.models()[0]!, { prompt: "Push", cwd: temp("cwd"), may, signal: new AbortController().signal, onText: (t) => pieces.push(t), onStep: (s) => steps.push(s), ...(yes === undefined ? {} : { approve: async (r) => (asked.push(r), yes) }) });
      return { pieces, steps, asked, answer };
    };
    const allowed = await run(true, "edit");
    expect(allowed.pieces).toEqual(["Let me ", "push."]);
    expect(allowed.asked).toEqual([{ command: "git push", reason: expect.stringContaining("Push it") }]);
    expect(allowed.steps).toEqual([{ call: "git push", ok: true, output: "pushed" }]);
    expect(allowed.answer).toBe(`Pushed.${limits}`);
    expect((await run(false, "edit")).steps).toEqual([{ call: "git push", ok: false, output: "no" }]);
    expect((await run(undefined, "edit")).answer).toMatch(/^Not pushed/);
    // Read only never asks and never allows.
    expect(await run(true, "read")).toMatchObject({ asked: [], answer: expect.stringMatching(/^Not pushed/) });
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
});
