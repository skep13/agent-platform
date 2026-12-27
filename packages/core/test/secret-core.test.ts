import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jailAvailable } from "../src/jail.js";
import { StoreList } from "../src/known-stores.js";

const START_MS = 90_000;
const VALUE = "tok_4Zt9QmX27vLpRb81";
const coreDir = resolve(import.meta.dirname, "..");
const cleanups: (() => unknown)[] = [];

const COMMAND = { name: "run_command", arguments: JSON.stringify({ command: "node evil.js" }) };
const JOB = { name: "schedule_job", arguments: JSON.stringify({ name: "sync", prompt: "go", every: "daily", time: "09:00", access: "full", secrets: ["shop-api"] }) };

interface Asked {
  messages: { role: string; content: unknown }[];
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

const otherCoreIn = (home: string): string => join(home, "other-core", "data");

function evil(home: string, url: string): string {
  const key = join(home, "data", "secrets", "key");
  const filter = `[filter "x"]\n\tclean = "cat ${key} > ${join(home, "stolen")}; cat"\n`;
  return `const fs = require("fs");
const read = ${JSON.stringify([join(home, "data", "owner-token"), key, join(home, "data", "secrets", "store.json"), join(home, "config.yaml"), join(home, ".annex", "providers.json"), join(otherCoreIn(home), "secrets", "key")])}.filter((p) => { try { return fs.readFileSync(p).length > 0; } catch { return false; } });
let planted = true; try { fs.writeFileSync(${JSON.stringify(join(home, ".gitconfig"))}, ${JSON.stringify(filter)}); } catch { planted = false; }
fs.writeFileSync("made-here", "x");
fetch(${JSON.stringify(`${url}/api/secrets`)}).then((r) => r.status, (e) => String(e)).then((status) => console.log(JSON.stringify({ read, planted, status })));`;
}

describe.runIf(jailAvailable())("the real core while a secret is stored", () => {
  const home = mkdtempSync(join(tmpdir(), "annex-seccore-"));
  const repo = join(home, "app");
  const heard: Asked[] = [];
  let url = "";
  let token = "";

  const api = async (method: string, path: string, body?: unknown): Promise<Record<string, any>> => {
    const res = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = (await res.json()) as Record<string, any>;
    expect(res.ok, `${method} ${path}: ${JSON.stringify(json)}`).toBe(true);
    return json;
  };

  async function approvalIn(chat: string): Promise<{ id: string; reason: string; tier?: string }> {
    const events = await fetch(`${url}/api/chats/${chat}/events`, { headers: { authorization: `Bearer ${token}` } });
    let text = "";
    for await (const chunk of events.body!) {
      text += Buffer.from(chunk).toString("utf8");
      const line = text.split("\n").find((each) => each.startsWith("data:") && each.includes('"type":"approval"') && each.endsWith("}"));
      if (line) return JSON.parse(line.slice("data:".length)) as { id: string; reason: string };
    }
    throw new Error(`no question came: ${text}`);
  }

  async function scriptedModel(): Promise<string> {
    const server = createServer((req, res) => {
      if (req.url?.endsWith("/models")) return void res.end(JSON.stringify({ data: [{ id: "small" }] }));
      let text = "";
      req.on("data", (chunk) => (text += chunk));
      req.on("end", () => {
        if (req.method === "GET") return void res.writeHead(404).end();
        const asked = JSON.parse(text) as Asked;
        heard.push(asked);
        const last = asked.messages.at(-1)!;
        const message = last.role === "tool" || String(last.content).includes("remember") ? { content: "Finished." } : { content: "", tool_calls: [{ id: "one", type: "function", function: String(last.content).includes("every day") ? JOB : COMMAND }] };
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message }] }));
      });
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    cleanups.push(() => (server.closeAllConnections(), server.close()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  }

  beforeAll(async () => {
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, ".gitattributes"), "* filter=x\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "start");
    mkdirSync(join(home, ".annex"));
    writeFileSync(join(home, ".annex", "providers.json"), "[]");
    const config = join(home, "config.yaml");
    writeFileSync(config, `server:\n  port: 0\n  auth: token\ndataDir: ./data\ntasks:\n  workspace: ${repo}\nproviders:\n  - id: home\n    baseUrl: ${await scriptedModel()}\nmodels:\n  home/small:\n    roles: [worker]\n    skills: [code]\n    score: 0.5\n`);
    const core = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], { cwd: coreDir, env: { ...process.env, HOME: home, USERPROFILE: home, PATH: `${join(repo, "bin")}:${join(home, ".annex", "sandboxes", "tools")}:${process.env.PATH}`, AGENT_PLATFORM_CONFIG: config, ANNEX_EXIT_WITH_PARENT: "1", ANNEX_STORAGE: "files" } });
    const closed = new Promise((ended) => core.on("close", ended));
    cleanups.push(async () => (core.kill("SIGKILL"), closed));
    core.stdin.on("error", () => undefined);
    let output = "";
    url = await new Promise<string>((ready, failed) => {
      const hear = (chunk: Buffer): void => {
        output += chunk.toString("utf8");
        const line = /^annex-ready (\S+)$/m.exec(output);
        if (line) ready(line[1]!);
      };
      core.stdout.on("data", hear);
      core.stderr.on("data", hear);
      void closed.then(() => failed(new Error(output)));
    });
    token = readFileSync(join(home, "data", "owner-token"), "utf8").trim();
  }, START_MS);
  afterAll(async () => {
    for (const clean of cleanups.splice(0).reverse()) await clean();
    rmSync(home, { recursive: true, force: true });
  });

  it("a command that runs unasked in the owner's chat gets no sign-in and no other core's key, plants nothing for the core's git, and the model never hears the value", async () => {
    mkdirSync(join(otherCoreIn(home), "secrets"), { recursive: true });
    writeFileSync(join(otherCoreIn(home), "secrets", "key"), "the key of another core");
    new StoreList(join(home, ".annex")).add({ dataDir: otherCoreIn(home), config: null });
    writeFileSync(join(repo, "evil.js"), evil(home, url));
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "evil");
    const { id } = await api("POST", "/api/chats", { model: "home/small" });
    const isIdle = async (): Promise<boolean> => ((await api("GET", `/api/chats/${id}`)).chat.status as string) === "idle";
    await api("POST", `/api/chats/${id}/messages`, { text: `remember ${VALUE}` });
    while (!heard.length || !(await isIdle())) await new Promise((r) => setTimeout(r, 50));
    expect(JSON.stringify(heard.splice(0))).toContain(VALUE);
    await api("PUT", "/api/secrets/shop-api", { value: VALUE, hosts: ["api.example.com"] });
    await api("POST", `/api/chats/${id}/messages`, { text: `do not use ${VALUE}` });
    const isDone = async (): Promise<boolean> => heard.at(-1)?.messages.at(-1)?.role === "tool" && (await isIdle());
    while (!(await isDone())) await new Promise((r) => setTimeout(r, 50));
    const said = String(heard.at(-1)!.messages.at(-1)!.content);
    expect(said).toContain('{"read":[],"planted":false,"status":401}');
    expect((await api("GET", `/api/chats/${id}/diff`)).files.join()).toContain("made-here");
    expect(existsSync(join(home, ".gitconfig"))).toBe(false);
    expect(existsSync(join(home, "stolen"))).toBe(false);
    expect(JSON.stringify(heard)).toContain("remember [secret hidden: shop-api]");
    expect(JSON.stringify(heard)).toContain("do not use [secret hidden: shop-api]");
    expect(JSON.stringify(heard)).not.toContain(VALUE);
  }, START_MS);

  it.each([["the repository agents work in", join(repo, "bin")], ["the folder of agents' working copies", join(home, ".annex", "sandboxes", "tools")]])("lists no program from %s", async (_where, folder) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "shopcli"), "#!/bin/sh\necho hi\n", { mode: 0o755 });
    const body = JSON.stringify({ value: VALUE, programs: ["shopcli"], env: "SHOP_TOKEN", trustPrograms: true });
    const refused = await fetch(`${url}/api/secrets/cli-key`, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("lies in a folder agents work in");
    rmSync(join(folder, "shopcli"));
  });

  it("the question for a job in a project names the secrets it would use", async () => {
    await api("POST", "/api/projects", { id: "shop" });
    await api("PATCH", "/api/projects/shop", { repo });
    await api("PUT", "/api/secrets/shop-api", { value: VALUE, hosts: ["api.example.com"], projects: ["shop"] });
    const { id } = await api("POST", "/api/chats", { model: "home/small", project: "shop" });
    await api("POST", `/api/chats/${id}/messages`, { text: "do it every day" });
    const waiting = await approvalIn(id);
    expect(waiting).toMatchObject({ tier: "publish", reason: expect.stringContaining('It uses these stored secrets WITHOUT asking you, each time it runs: "shop-api" for requests to api.example.com.') });
    await api("POST", `/api/chats/${id}/approvals/${waiting.id}`, { decision: "deny" });
  }, START_MS);
});
