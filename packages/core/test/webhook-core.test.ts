import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signWebhook } from "../src/webhook.js";

const START_MS = 90_000;
const POLL_MS = 50;
const KEY = randomBytes(32);
const ANSWER = "Hello from the cloud";
const coreDir = resolve(import.meta.dirname, "..");
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});
const soon = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: START_MS / 2, interval: POLL_MS });

type Posted = Record<string, unknown>;

async function serverFor(answer: (path: string, body: string) => unknown): Promise<string> {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    res.setHeader("content-type", "application/json").end(JSON.stringify(answer(req.url!, body)));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function coreWithWebhook() {
  const posted: Posted[] = [];
  const bridge = await serverFor((_path, body) => {
    posted.push(JSON.parse(body) as Posted);
    return {};
  });
  const model = await serverFor((path) => (path.endsWith("/models") ? { data: [{ id: "big" }] } : { choices: [{ message: { role: "assistant", content: ANSWER } }] }));
  const home = mkdtempSync(join(tmpdir(), "annex-webhook-core-"));
  writeFileSync(join(home, "config.yaml"), JSON.stringify({
    server: { port: 0, auth: "token" },
    dataDir: "./data",
    providers: [{ id: "cloud", baseUrl: `${model}/v1`, data: "no-training" }],
    connectors: { webhook: { enabled: true, url: bridge, ownerIds: ["ann"], secretEnv: "TEST_WEBHOOK" } },
  }));
  const child = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_PLATFORM_CONFIG: join(home, "config.yaml"), ANNEX_EXIT_WITH_PARENT: "1", ANNEX_STORAGE: "files", TEST_WEBHOOK: `whsec_${KEY.toString("base64")}` },
  });
  const exit = new Promise<void>((done) => child.on("close", () => done()));
  cleanups.push(async () => {
    child.kill("SIGKILL");
    await exit;
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part: Buffer) => (output += part.toString("utf8")));
  const url = await soon(() => {
    const ready = /^annex-ready (\S+)$/m.exec(output);
    expect(ready, output).not.toBeNull();
    return ready![1]!;
  });
  await soon(() => expect(posted).toContainEqual({ type: "hello" }));
  const headers = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(home, "data", "owner-token"), "utf8").trim()}` };
  const api = async (path: string, body?: unknown) => (await fetch(`${url}/api${path}`, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) })).json() as Promise<Record<string, unknown>>;
  let sent = 0;
  const post = async (payload: Posted) => {
    const body = JSON.stringify(payload);
    const id = `msg_${++sent}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const reply = await fetch(`${url}/api/connectors/webhook`, { method: "POST", headers: { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": signWebhook(KEY, id, timestamp, body) }, body });
    return reply.status;
  };
  return { posted, api, post };
}

describe("the real core with a webhook", () => {
  it("puts a job's question to the owner there, and takes the answer over its route", async () => {
    const { posted, api, post } = await coreWithWebhook();
    const { id } = await api("/tasks", { prompt: "Say hello", data: "local-only" });
    const question = await soon(() => {
      const found = posted.find(({ type }) => type === "question");
      expect(found).toBeDefined();
      return found!;
    });
    expect(question.user).toBe("ann");
    expect(await post({ type: "answer", user: "ann", question: question.question, answer: "allow" })).toBe(202);
    await soon(async () => expect((await api(`/tasks/${String(id)}`)).result).toContain(ANSWER));
  }, START_MS);
});
