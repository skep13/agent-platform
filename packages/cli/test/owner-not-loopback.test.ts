import { serve } from "@hono/node-server";
import { mkdtempSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Auth } from "../../core/src/auth.js";
import { ChatService } from "../../core/src/chat-service.js";
import { normalizeConfig } from "../../core/src/config.js";
import { Registry } from "../../core/src/registry.js";
import { createApp } from "../../core/src/server.js";
import { TaskStore } from "../../core/src/tasks.js";
import { Client } from "../src/client.js";
import { resolveToken } from "../src/token.js";

const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

let server: Server;
let url: string;
let dataDir: string;

beforeAll(async () => {
  dataDir = tempDir("annex-cli-owner-data-");
  const home = tempDir("annex-cli-owner-home-");
  const config = normalizeConfig({
    server: { auth: "token" },
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } },
  });
  const registry = new Registry(config, async () => ["coder"]);
  await registry.refresh();
  const tasks = new TaskStore(registry, async () => "", null);
  const chats = new ChatService({ registry, turn: async () => ({ content: "ok", toolCalls: [] }), home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => null });
  const app = createApp(config, registry, tasks, new Auth(dataDir), chats);
  server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }) as Server;
  await new Promise<void>((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(
  () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
);

const cliToken = () => resolveToken({ server: url, env: { ANNEX_DATA_DIR: dataDir }, cwd: tempDir("annex-cli-owner-cwd-"), readTextFile: (path) => readFileSync(path, "utf8") });

describe("the CLI on this machine, against a core in token mode", () => {
  it("finds the owner token and opens a chat in the folder it was started in", async () => {
    const token = cliToken();
    expect(token).toBeTruthy();
    const folder = tempDir("annex-cli-owner-folder-");
    const chat = await new Client(url, fetch, token).createChat({ repo: folder, mode: "plan" });
    expect(chat.repo).toContain("annex-cli-owner-folder-");
  });

  it("gets nothing from the loopback address alone", async () => {
    const folder = tempDir("annex-cli-owner-folder-");
    await expect(new Client(url, fetch).createChat({ repo: folder })).rejects.toThrow(/answered 401/);
    await expect(new Client(url, fetch).chats()).rejects.toThrow(/answered 401/);
  });

  it("does not open an unlisted folder for a request a tunnel forwarded to loopback", async () => {
    const folder = tempDir("annex-cli-owner-folder-");
    const forwarded = await fetch(`${url}/api/chats`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cliToken()}`, "x-forwarded-for": "203.0.113.7" },
      body: JSON.stringify({ repo: folder }),
    });
    expect(forwarded.status).toBe(400);
  });
});
