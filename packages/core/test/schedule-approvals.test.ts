import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { ConnectorRegistry, type Connector, type ConnectorStatus } from "../src/connectors.js";
import type { TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";

const tmp = () => mkdtempSync(join(tmpdir(), "schedule-approvals-"));
const COMMANDS = ["uname -s", "npm publish"];
const OWNER = { id: 7, name: "ann" };

const turn: TurnFn = async (req) => {
  const command = COMMANDS[req.messages.filter((m) => m.role === "tool").length];
  return command ? { content: "", toolCalls: [{ id: command, name: "run_command", arguments: JSON.stringify({ command }) }] } : { content: "done", toolCalls: [] };
};

function connector(id: string, state: ConnectorStatus["state"], confirm: Connector["confirm"] = async () => ({ yes: false, who: "ann" })) {
  return { id, start: vi.fn(), stop: vi.fn(), send: vi.fn(async () => undefined), status: () => ({ id, state, pendingApprovals: 0 }), confirm: vi.fn(confirm) };
}

async function setUp(connectors: Connector[]) {
  const registry = new Registry(normalizeConfig({ providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } }), async () => ["m"]);
  await registry.refresh();
  const home = tmp();
  writeFileSync(join(home, "telegram.json"), JSON.stringify({ token: "stand-in", allowed: [OWNER], access: "ask" }));
  const chats = new ChatService({ registry, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => null });
  const onPhone: string[] = [];
  const fetchFn = (async (_url: unknown, init?: RequestInit) => {
    const { text = "" } = JSON.parse(String(init?.body)) as { text?: string };
    onPhone.push(text);
    const code = /"no (\d{4})"/.exec(text)?.[1];
    if (code) setTimeout(() => void assistant.telegram.receive({ chat: { id: OWNER.id }, text: `no ${code}` }), 1);
    return new Response(JSON.stringify({ ok: true, result: {} }));
  }) as typeof fetch;
  const folder = tmp();
  const assistant = createAssistant(chats, home, () => folder, fetchFn);
  assistant.useApprover(new ConnectorRegistry(connectors));
  const runJob = async () => {
    const job = assistant.scheduler.add({ name: "nightly", prompt: "go", every: "daily", time: "09:00", access: "ask" });
    await assistant.scheduler.fire(job.id);
    expect(assistant.scheduler.list()[0]!.lastError).toBeUndefined();
  };
  return { assistant, runJob, questionsOnPhone: () => onPhone.filter((text) => text.includes("wants to run")) };
}

it("puts the questions of a scheduled job to the connected app, and marks those only the owner may answer", async () => {
  const [slack, matrix] = [connector("slack", "error"), connector("matrix", "connected")];
  const { runJob, questionsOnPhone } = await setUp([slack, matrix]);
  await runJob();
  expect(matrix.confirm.mock.calls.map(([question, , , ownerOnly]) => [COMMANDS.find((c) => question.includes(c)), ownerOnly])).toEqual([["uname -s", false], ["npm publish", true]]);
  expect(matrix.confirm.mock.calls[0]![0]).toContain("nightly");
  expect(slack.confirm).not.toHaveBeenCalled();
  expect(questionsOnPhone()).toEqual([]);
});

it("takes a question the app does not repeat for a no, not for a yes or a failure", async () => {
  const webhook = connector("webhook", "connected", async () => { throw new Error("answer it in the app"); });
  const { runJob } = await setUp([webhook]);
  await runJob();
  expect(webhook.confirm).toHaveBeenCalledTimes(2);
});

it("asks on the phone as before when no app is connected", async () => {
  const { runJob, questionsOnPhone } = await setUp([connector("matrix", "error")]);
  await runJob();
  expect(questionsOnPhone()).toHaveLength(2);
});

it("asks about a chat on the phone there, not in another app", async () => {
  const matrix = connector("matrix", "connected");
  const { assistant, questionsOnPhone } = await setUp([matrix]);
  await assistant.telegram.receive({ chat: { id: OWNER.id }, text: "do it" });
  expect(questionsOnPhone()).toHaveLength(2);
  expect(matrix.confirm).not.toHaveBeenCalled();
});
