import { serve } from "@hono/node-server";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { normalizeConfig } from "../../core/src/config.js";
import type { ChatFn, ChatRequest } from "../../core/src/llm.js";
import { Registry } from "../../core/src/registry.js";
import { createApp } from "../../core/src/server.js";
import { TaskStore } from "../../core/src/tasks.js";
import { run, type Io } from "../src/cli.js";

export const PLAN = {
  split: true,
  reason: "Two parts",
  subtasks: [
    { id: "intro", title: "Write the introduction", instructions: "Introduce tea." },
    { id: "history", title: "Write the history", instructions: "History of tea." },
  ],
};

export type Held = { req: ChatRequest; reply: (text: string) => void };

export interface FakeModels {
  chat: ChatFn;
  held: Held[];
  holdWorkers: (on: boolean) => void;
  splitting: (on: boolean) => void;
}

export function roleOf(req: ChatRequest): "router" | "planner" | "combiner" | "overseer" | "worker" {
  const sys = req.messages[0]!.content;
  if (sys.includes("route")) return "router";
  if (sys.includes("decide whether")) return "planner";
  if (sys.includes("combine")) return "combiner";
  if (sys.includes("oversee")) return "overseer";
  return "worker";
}

export function fakeModels(): FakeModels {
  const held: Held[] = [];
  let hold = false;
  let split = false;
  let workerCalls = 0;
  const chat: ChatFn = (req) => {
    const role = roleOf(req);
    if (role === "worker" && hold) return new Promise((resolve) => held.push({ req, reply: resolve }));
    switch (role) {
      case "router":
        return Promise.resolve('{"skill":"answer","reason":"plain question"}');
      case "planner":
        return Promise.resolve(split ? JSON.stringify(PLAN) : '{"split":false,"reason":"small"}');
      case "combiner":
        return Promise.resolve("combined answer");
      case "overseer":
        return Promise.resolve('{"verdict":"approve","notes":"fine"}');
      default: {
        workerCalls++;
        const last = req.messages.at(-1)!.content;
        return Promise.resolve(last.includes("The owner asked for changes") ? `revised answer ${workerCalls}` : `answer ${workerCalls}`);
      }
    }
  };
  return { chat, held, holdWorkers: (on) => (hold = on), splitting: (on) => (split = on) };
}

export interface Core {
  url: string;
  store: TaskStore;
  models: FakeModels;
  close: () => Promise<void>;
}

export async function startCore(): Promise<Core> {
  const config = normalizeConfig({
    providers: [{ id: "fake", baseUrl: "http://fake.test/v1" }],
    models: {
      "fake/tiny": { roles: ["router"], score: 0.5 },
      "fake/big": { roles: ["worker", "overseer"], score: 0.9 },
      "fake/mid": { roles: ["worker", "overseer"], score: 0.7 },
    },
  });
  const registry = new Registry(config, async () => ["tiny", "big", "mid"]);
  await registry.refresh();
  const models = fakeModels();
  const store = new TaskStore(registry, models.chat, null, 1, config.tasks.split);
  const app = createApp(config, registry, store);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }) as Server;
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    store,
    models,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export interface Result {
  code: number;
  out: string;
  err: string;
}

export async function cli(args: string[], server: string | null, extra: Partial<Io> = {}): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const argv = server === null ? args : [...args, "--server", server];
  const code = await run(argv, { env: {}, out: (t) => out.push(t), err: (t) => err.push(t), ...extra });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

export async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition never became true");
}

export async function settled(core: Core, id: string): Promise<void> {
  await until(() => !["queued", "running"].includes(core.store.get(id)!.status));
}
