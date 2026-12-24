import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";

it("validates Slack configuration without accepting literal tokens", () => {
  const settings = { enabled: true, teamId: "TOWNER", ownerIds: ["UOWNER"], channelId: null, appTokenEnv: "SLACK_APP_TOKEN", botTokenEnv: "SLACK_BOT_TOKEN" };
  expect(normalizeConfig({ connectors: { slack: settings } }).connectors.slack).toEqual(settings);
  expect(() => normalizeConfig({ connectors: { slack: { ...settings, botToken: "literal" } } })).toThrow();
  expect(() => normalizeConfig({ connectors: { slack: { ...settings, ownerIds: [] } } })).toThrow();
  expect(() => normalizeConfig({ connectors: { slack: { ...settings, appTokenEnv: "bad name" } } })).toThrow();
  expect(() => normalizeConfig({ connectors: { slack: { ...settings, teamId: "" } } })).toThrow();
  expect(normalizeConfig({}).connectors.slack).toBeNull();
  expect(normalizeConfig({ connectors: null }).connectors.slack).toBeNull();
});

it("lets Slack name which owner answers, and leaves older settings as they were", () => {
  const settings = { teamId: "TOWNER", ownerIds: ["UONE", "UTWO"] };
  const read = (slack: unknown) => normalizeConfig({ connectors: { slack } }).connectors.slack!;
  expect(read(settings)).not.toHaveProperty("approverId");
  expect(read({ ...settings, approverId: "UTWO" }).approverId).toBe("UTWO");
  for (const approverId of ["UTHREE", "", null, ["UONE"]]) expect(() => read({ ...settings, approverId })).toThrow("approverId must be one of");
});

it("starts and stops registered connectors and routes confirmations", async () => {
  const { ConnectorRegistry } = await import("../src/connectors.js");
  const connector = { id: "fake", start: vi.fn(), stop: vi.fn(), send: vi.fn(), status: () => ({ id: "fake", state: "connected" as const, pendingApprovals: 0 }), confirm: vi.fn(async () => ({ yes: true, who: "owner" })) };
  const registry = new ConnectorRegistry([connector]);
  const controller = new AbortController();
  registry.start(controller.signal);
  expect(connector.start).toHaveBeenCalledWith(controller.signal);
  expect(registry.reachable()).toBe(true);
  expect(registry.channel()).toBe("fake");
  expect(await registry.confirm("Question", controller.signal, true)).toEqual({ yes: true, who: "owner" });
  expect(registry.status()).toEqual([connector.status()]);
  registry.stop();
  expect(connector.stop).toHaveBeenCalledOnce();
});

it("routes owner chat read-only, jobs to the timeline, and task results back to their source", async () => {
  const { ConnectorService } = await import("../src/connector-service.js");
  const tasks = Object.assign(new EventEmitter(), { create: vi.fn(() => ({ id: "task-1" })) });
  const chats = { create: vi.fn(async () => ({ id: "chat-1" })), ask: vi.fn(async () => "chat answer") };
  const send = vi.fn(async () => undefined);
  const service = new ConnectorService(tasks as any, chats as any, "/shared", send);
  const source = { connector: "slack", channel: "DOWNER", user: "UOWNER", text: "hello" };
  expect(await service.receive(source)).toBe("chat answer");
  expect(chats.create).toHaveBeenCalledWith(expect.objectContaining({ unattended: true, mode: "plan", writes: false }));
  expect(await service.receive({ ...source, text: "/job make a plan" })).toContain("task-1");
  expect(tasks.create).toHaveBeenCalledWith("make a plan", { tier: "ask" });
  tasks.emit("event", "unrelated", { type: "done", result: "private" });
  expect(send).not.toHaveBeenCalled();
  tasks.emit("event", "task-1", { type: "done", result: "finished" });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith("slack", "DOWNER", expect.stringContaining("finished")));
  service.stop();
  expect(tasks.listenerCount("event")).toBe(0);
});

it("accepts job: messages without requiring a Slack slash command", async () => {
  const { ConnectorService } = await import("../src/connector-service.js");
  const tasks = Object.assign(new EventEmitter(), { create: vi.fn(() => ({ id: "task-2" })) });
  const service = new ConnectorService(tasks as any, undefined, "/shared", vi.fn());
  expect(await service.receive({ connector: "slack", channel: "DOWNER", user: "UOWNER", text: "job: plan this" })).toContain("task-2");
  expect(tasks.create).toHaveBeenCalledWith("plan this", { tier: "ask" });
  expect(await service.receive({ connector: "slack", channel: "DOWNER", user: "UOWNER", text: "job:   " })).toContain("description");
  expect(tasks.create).toHaveBeenCalledTimes(1);
  service.stop();
});

it("keeps job source subscriptions for later owner revisions", async () => {
  const { ConnectorService } = await import("../src/connector-service.js");
  const tasks = Object.assign(new EventEmitter(), { create: vi.fn(() => ({ id: "task-3" })) });
  const send = vi.fn(async () => undefined);
  const service = new ConnectorService(tasks as any, undefined, "/shared", send);
  await service.receive({ connector: "slack", channel: "DOWNER", user: "UOWNER", text: "/job plan" });
  tasks.emit("event", "task-3", { type: "done", result: "draft" });
  tasks.emit("event", "task-3", { type: "done", result: "revised" });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  tasks.emit("event", "task-3", { type: "approved" });
  tasks.emit("event", "task-3", { type: "done", result: "ignored" });
  expect(send).toHaveBeenCalledTimes(2);
  service.stop();
});

it("serves connector health over real HTTP behind existing authentication", async () => {
  const { serve } = await import("@hono/node-server");
  const { mkdtempSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { Auth } = await import("../src/auth.js");
  const { Registry } = await import("../src/registry.js");
  const { TaskStore } = await import("../src/tasks.js");
  const { createApp } = await import("../src/server.js");
  const { ConnectorRegistry } = await import("../src/connectors.js");
  const config = normalizeConfig({});
  const registry = new Registry(config, async () => []);
  const tasks = new TaskStore(registry, async () => "answer", null);
  const auth = new Auth(mkdtempSync(join(tmpdir(), "connector-status-")));
  const connectors = new ConnectorRegistry([]);
  const app = createApp(config, registry, tasks, auth, undefined, undefined, undefined, undefined, null, connectors);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/info`;
    expect((await fetch(url)).status).toBe(401);
    const response = await fetch(url, { headers: { authorization: `Bearer ${readFileSync(auth.ownerTokenPath, "utf8").trim()}` } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ name: config.brand.name, connectors: [] });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("runs a real TaskStore job and returns its result through the bridge", async () => {
  const { Registry } = await import("../src/registry.js");
  const { TaskStore } = await import("../src/tasks.js");
  const { ConnectorService } = await import("../src/connector-service.js");
  const config = normalizeConfig({ tasks: { split: { enabled: false } }, providers: [{ id: "fake", baseUrl: "http://127.0.0.1/v1" }] });
  const registry = new Registry(config, async () => ["worker"]);
  await registry.refresh();
  const tasks = new TaskStore(registry, async () => "finished local job", null, 0, config.tasks.split);
  const send = vi.fn(async () => undefined);
  const service = new ConnectorService(tasks, undefined, "/shared", send);
  try {
    await service.receive({ connector: "slack", user: "UOWNER", channel: "DOWNER", text: "job: hello" });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith("slack", "DOWNER", expect.stringContaining("finished local job")));
    expect(tasks.list()[0]!.events.map((e) => e.type)).toEqual(expect.arrayContaining(["created", "routed", "output", "done"]));
  } finally {
    service.stop();
  }
});

it("keeps revision delivery after recoverable stopped or failed events", async () => {
  const { ConnectorService } = await import("../src/connector-service.js");
  const tasks = Object.assign(new EventEmitter(), { create: vi.fn(() => ({ id: "task-4" })), get: vi.fn(() => ({ status: "awaiting_approval" })) });
  const send = vi.fn(async () => undefined);
  const service = new ConnectorService(tasks as any, undefined, "/shared", send);
  await service.receive({ connector: "slack", user: "UOWNER", channel: "DOWNER", text: "job: plan" });
  tasks.emit("event", "task-4", { type: "stopped" });
  tasks.emit("event", "task-4", { type: "done", result: "revised" });
  expect(send).toHaveBeenCalledTimes(2);
  service.stop();
});
