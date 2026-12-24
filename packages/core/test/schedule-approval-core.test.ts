import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const START_MS = 90_000;
const ANSWER_MS = 30_000;
const coreDir = resolve(import.meta.dirname, "..");
const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

async function answering(reply: (path: string, body: string) => unknown): Promise<string> {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += String(part);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply(req.url!, body)));
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const COMMAND = { role: "assistant", content: "", tool_calls: [{ id: "one", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: "uname -s" }) } }] };

it("puts the question of a scheduled job to the connected app in a running core", async () => {
  const delivered: { type: string; text?: string }[] = [];
  const app = await answering((_path, body) => {
    delivered.push(JSON.parse(body) as { type: string });
    return {};
  });
  const model = await answering((path, body) => (path.endsWith("/models") ? { data: [{ id: "m" }] } : { choices: [{ message: body.includes('"role":"tool"') ? { role: "assistant", content: "done" } : COMMAND }] }));
  const home = mkdtempSync(join(tmpdir(), "schedule-core-"));
  for (const folder of ["work", "annex-files"]) mkdirSync(join(home, folder));
  const config = {
    server: { port: 0, auth: "token" },
    dataDir: "./data",
    tasks: { workspace: join(home, "work") },
    providers: [{ id: "h", baseUrl: `${model}/v1` }],
    models: { "h/m": { roles: ["worker"], skills: ["code"] } },
    connectors: { webhook: { enabled: true, url: app, ownerIds: ["ann"] } },
  };
  writeFileSync(join(home, "config.yaml"), JSON.stringify(config));
  const core = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_PLATFORM_CONFIG: join(home, "config.yaml"), ANNEX_EXIT_WITH_PARENT: "1", ANNEX_STORAGE: "files", ANNEX_WEBHOOK_SECRET: SECRET },
  });
  const exit = new Promise((done) => core.on("close", done));
  cleanups.push(async () => {
    core.kill("SIGKILL");
    await exit;
  });
  let output = "";
  for (const stream of [core.stdout, core.stderr]) stream.on("data", (d: Buffer) => (output += d.toString("utf8")));
  await vi.waitFor(() => expect(output).toMatch(/^annex-ready \S+$/m), { timeout: START_MS });
  await vi.waitFor(() => expect(delivered.map((d) => d.type)).toContain("hello"));
  const url = /^annex-ready (\S+)$/m.exec(output)![1]!;
  const headers = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(home, "data", "owner-token"), "utf8").trim()}` };
  const post = async (path: string, body: unknown) => (await fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) })).json() as Promise<{ id: string }>;
  const job = await post("/api/schedules", { name: "nightly", prompt: "go", every: "daily", time: "09:00", access: "ask" });
  await post(`/api/schedules/${job.id}/run`, {});
  await vi.waitFor(() => expect(delivered.filter((d) => d.type === "question").map((d) => d.text)).toEqual([expect.stringMatching(/nightly.*\nuname -s/)]), { timeout: ANSWER_MS });
}, START_MS);
