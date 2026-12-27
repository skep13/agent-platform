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
    expect(turnArgs("chatgpt", "gpt-a", "read").join(" ")).toContain("--sandbox read-only");
    expect(turnArgs("chatgpt", "gpt-a", "edit").join(" ")).toContain("-a never exec --sandbox workspace-write");
    expect(turnArgs("chatgpt", "gpt-a", "auto").join(" ")).toContain("exec --approve-for-me");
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
    writeFileSync(program, '#!/bin/sh\ncat > /dev/null\necho changed > a.txt\necho "I changed it."\n');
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
    await expect(chats.ask(id, "Again", "drew")).rejects.toThrow("Only the owner");
    (chats as unknown as { markTokenTouched(l: unknown): void }).markTokenTouched(await (chats as unknown as { open(id: string): Promise<unknown> }).open(id));
    await expect(chats.ask(id, "And now?")).rejects.toThrow("nobody else has written in");
  });
});
