import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { discordConnector, telegramConnector } from "../src/bot-connectors.js";
import { ConnectorRegistry } from "../src/connectors.js";
import { Discord } from "../src/discord.js";
import { Telegram } from "../src/telegram.js";

const USER = "123456789012345678";
const OWNER = { id: 7, name: "ann" };
const GUEST = { id: 8, name: "ben" };
const controllers: AbortController[] = [];

interface Call { path: string; body: any }

function wired(saved: { discord?: boolean; telegram?: boolean; paired?: boolean; failing?: boolean }) {
  const home = mkdtempSync(join(tmpdir(), "bot-connectors-"));
  if (saved.discord) writeFileSync(join(home, "discord.json"), JSON.stringify({ token: "discord-stand-in", user: USER }));
  if (saved.telegram) writeFileSync(join(home, "telegram.json"), JSON.stringify({ token: "telegram-stand-in", allowed: saved.paired === false ? [] : [OWNER, GUEST] }));
  const calls: Call[] = [];
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: saved.failing ? 500 : 200 });
  const fetchFn = vi.fn(async (input: unknown, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace(/^\/(?:bot[^/]+|api\/v10)/, "");
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (saved.failing) return reply({ ok: false, description: "says telegram-stand-in", message: "says discord-stand-in" });
    if (path === "/getUpdates") return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("stopped"))));
    if (path.includes("/reactions/%E2%9C%85") && !path.endsWith("/@me")) return reply([{ id: USER }]);
    if (path.includes("/reactions/") || path.includes("messages") && !init?.body) return reply([]);
    return reply({ ok: true, id: "900", username: "bot", result: { username: "bot" } });
  }) as unknown as typeof fetch;
  const discord = new Discord(home, fetchFn, 1);
  const telegram = new Telegram(home, async () => "answer", fetchFn);
  const registry = new ConnectorRegistry([discordConnector(discord), telegramConnector(telegram)]);
  const controller = new AbortController();
  controllers.push(controller);
  registry.start(controller.signal);
  const sent = () => calls.filter((c) => c.path === "/sendMessage");
  const asked = () => vi.waitFor(() => {
    const questions = sent();
    expect(questions.length).toBeGreaterThan(0);
    return questions;
  });
  return { registry, discord, telegram, controller, sent, asked };
}

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.abort();
});

it("reaches Discord first, then a paired phone, then nobody", () => {
  expect(wired({ discord: true, telegram: true }).registry.channel()).toBe("discord");
  expect(wired({ telegram: true }).registry.channel()).toBe("telegram");
  expect(wired({ telegram: true, paired: false }).registry.reachable()).toBe(false);
  const none = wired({});
  expect(none.registry.reachable()).toBe(false);
  expect(none.registry.status()).toEqual([{ id: "discord", state: "stopped", pendingApprovals: 0 }, { id: "telegram", state: "stopped", pendingApprovals: 0 }]);
});

it("passes on Discord's answer with who gave it", async () => {
  const { registry, controller } = wired({ discord: true });
  expect(await registry.confirm("Run it?", controller.signal, true)).toEqual({ yes: true, who: USER });
});

it("puts a question only the owner may answer to the owner's phone alone", async () => {
  const { registry, telegram, controller, asked, sent } = wired({ telegram: true });
  const answer = registry.confirm("Publish?", controller.signal, true);
  const [question, ...others] = await asked();
  expect(others).toEqual([]);
  expect(question!.body.chat_id).toBe(OWNER.id);
  expect(registry.status()[1]!.pendingApprovals).toBe(1);
  const code = /yes (\d{4})/.exec(question!.body.text)![1];
  await telegram.receive({ chat: { id: GUEST.id }, text: `yes ${code}` });
  expect(sent().at(-1)!.body.text).toContain("Only the owner's phone");
  await telegram.receive({ chat: { id: OWNER.id }, text: `no ${code}` });
  expect(await answer).toEqual({ yes: false, who: "ann" });
  expect(registry.status()[1]!.pendingApprovals).toBe(0);
});

it("closes a phone question that was answered elsewhere", async () => {
  const { registry, asked } = wired({ telegram: true });
  const elsewhere = new AbortController();
  const answer = registry.confirm("Run it?", elsewhere.signal, false);
  await asked();
  elsewhere.abort();
  expect(await answer).toEqual({ yes: false, who: "" });
});

it("sends only to the linked account, and stops with the core", async () => {
  const { registry, controller, sent } = wired({ discord: true, telegram: true });
  await expect(registry.send("telegram", "99", "hi")).rejects.toThrow("Invalid Telegram chat");
  await expect(registry.send("discord", "1", "hi")).rejects.toThrow("Invalid Discord user");
  await registry.send("telegram", String(GUEST.id), "hi");
  expect(sent().at(-1)).toEqual({ path: "/sendMessage", body: { chat_id: GUEST.id, text: "hi" } });
  controller.abort();
  expect(registry.reachable()).toBe(false);
});

it("does not repeat what a service said in a status that named tokens can read", async () => {
  const { registry } = wired({ discord: true, telegram: true, failing: true });
  await vi.waitFor(() => expect(registry.status().every((s) => s.error)).toBe(true));
  expect(JSON.stringify(registry.status())).not.toContain("stand-in");
});
