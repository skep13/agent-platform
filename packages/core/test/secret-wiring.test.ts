import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Alerts } from "../src/alerts.js";
import { createAssistant } from "../src/assistant.js";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { runDelegate } from "../src/delegates.js";
import { Guard } from "../src/guard.js";
import { jailAvailable, protectFromJail, shield } from "../src/jail.js";
import type { Turn, TurnFn, TurnRequest } from "../src/llm.js";
import { scheduleTools } from "../src/owner-tools.js";
import { PreviewStore } from "../src/previews.js";
import { ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import { RunStore } from "../src/runs.js";
import { creatorCheck } from "../src/schedules.js";
import { secretRoutes } from "../src/secret-routes.js";
import { SecretStore } from "../src/secret-store.js";
import { SecretDesk } from "../src/secret-tools.js";
import { createApp } from "../src/server.js";
import { DEFAULT_COMMAND_POLICY } from "../src/tools.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task } from "../src/tasks.js";
import { certificateFor } from "./test-certificate.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const HIDDEN = "[secret hidden: shop-api]";
const HOST = "api.example.com";
const PROJECT = "shop";
const certificate = certificateFor(HOST);
const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-secwire-")));
const tmp = (name: string) => mkdtempSync(join(base, `${name}-`));
const smallHome = tmp("small-home");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: `${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }] });

let server: Server;
let host = "";
let hits = 0;
let answer: (res: ServerResponse) => void = (res) => void res.end(`welcome ${VALUE}`);

beforeAll(async () => {
  server = createServer(certificate, (_req, res) => {
    hits++;
    answer(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `${HOST}:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  hits = 0;
  vi.stubEnv("HOME", smallHome);
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
  rmSync(base, { recursive: true, force: true });
});

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return entry.isFile() ? [path] : [];
  });
}

async function setup(isOwnerKnown = true) {
  const folder = tmp("repo");
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "a\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "start");
  const [dataDir, home, shared] = [tmp("data"), tmp("home"), tmp("shared")];
  const config = normalizeConfig({ server: { auth: "token", allowedHosts: ["annex.example.com"] }, providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }], models: { "home/small": { roles: ["worker"], skills: ["code"], score: 0.5 } } });
  const registry = new Registry(config, async () => ["small"]);
  await registry.refresh();
  const auth = new Auth(dataDir);
  const sent: TurnRequest[] = [];
  let plan: Turn[] = [];
  const turn: TurnFn = async (req) => {
    sent.push(structuredClone({ ...req, signal: undefined, onText: undefined, onThinking: undefined, onUsage: undefined }));
    // It thinks of the value each time: that must be hidden as well as what it says.
    req.onThinking?.(`The key is ${VALUE}`);
    const lastUser = req.messages.map((m) => m.role).lastIndexOf("user");
    const done = req.messages.slice(lastUser + 1).filter((m) => m.role === "tool").length;
    return plan[done] ?? { content: "Finished.", toolCalls: [] };
  };
  const guard = new Guard(() => registry.list(), config);
  const secrets = new SecretDesk(new SecretStore(dataDir, () => true), { lookup: async () => ["127.0.0.1"], isPublic: () => true, ca: certificate.cert }, isOwnerKnown);
  guard.useSecretMask(secrets.mask.hide);
  const previews = new PreviewStore(join(home, "previews"));
  const tasks = new TaskStore(registry, async () => '{"verdict":"approve","notes":""}', dataDir, DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn, workspace: folder, sandboxDir: join(home, "task-sandboxes") }, undefined, guard);
  const projects = new ProjectStore(dataDir, home, { knownRepo: (given: string) => tasks.resolveRepo(given) !== null, knownToken: (name: string) => auth.listTokens().some((t) => t.name === name) });
  tasks.useProjects(projects);
  tasks.useSecrets(secrets);
  const chats = new ChatService({ registry, turn, home, guard, sandboxDir: join(home, "sandboxes"), repos: () => [{ name: "app", path: folder }], resolveRepo: (given) => (given === undefined || given === folder ? folder : null), projects, previews, secrets });
  const assistant = createAssistant(chats, home, () => shared);
  assistant.scheduler.useCreatorCheck(creatorCheck({ stampOf: (name) => auth.itemStampOfName(name), granted: () => true }));
  const app = createApp(config, registry, tasks, auth, chats, { ...assistant, home }, undefined, home, null, undefined, undefined, projects, { mounts: [secretRoutes(secrets.store, isOwnerKnown)] });
  const ownerToken = readFileSync(auth.ownerTokenPath, "utf8").trim();
  const api = async (token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, headers: res.headers, json: (await res.json()) as Record<string, any> };
  };
  const owner = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => api(ownerToken, method, path, body, headers);
  await owner("POST", "/api/projects", { id: PROJECT });
  await owner("PATCH", `/api/projects/${PROJECT}`, { repo: folder });
  const named = async (name: string) => {
    const token = (await owner("POST", "/api/tokens", { name })).json.token as string;
    await owner("POST", `/api/projects/${PROJECT}/tokens`, { name });
    return token;
  };
  const events: Record<string, any>[] = [];
  const chat = async (options: Record<string, unknown> = { project: PROJECT }) => {
    const { id } = (await owner("POST", "/api/chats", options)).json as { id: string };
    await chats.subscribe(id, 0, (_seq, event) => void events.push(event));
    return id;
  };
  const until = async <T>(find: () => T | undefined | false): Promise<T> => {
    for (let i = 0; i < 1000; i++) {
      const found = find();
      if (found) return found;
      await pause(10);
    }
    throw new Error("it never came");
  };
  const say = async (id: string, text: string, token = ownerToken) => {
    const from = events.length;
    const answered = await api(token, "POST", `/api/chats/${id}/messages`, { text });
    expect(answered.status).toBe(202);
    return from;
  };
  const finished = (from: number) => until(() => events.slice(from).find((e) => e.type === "done" || e.type === "error") && events.at(-1)!.status === "idle");
  const question = (from: number) => until(() => events.slice(from).find((e) => e.type === "approval"));
  const store = (changed: Record<string, unknown> = {}) => owner("PUT", "/api/secrets/shop-api", { value: VALUE, hosts: [host], projects: [PROJECT], ...changed });
  const taskDone = (id: string): Promise<Task> => until(() => (["queued", "running"].includes(tasks.get(id)!.status) ? undefined : tasks.get(id)!));
  const offeredTo = async (id: () => string) => {
    const before = sent.length;
    const task = id();
    await until(() => sent.length > before);
    tasks.stop(task);
    await taskDone(task);
    return sent[before]!.tools?.map((tool) => tool.name) ?? [];
  };
  const offered = () => sent.at(-1)!.tools?.map((tool) => tool.name) ?? [];
  return { folder, dataDir, home, api, owner, named, chat, say, finished, question, store, tasks, chats, assistant, secrets, sent, events, taskDone, offered, offeredTo, until, play: (steps: Turn[]) => void (plan = steps), auth };
}

const ask = () => call("secret_request", { secret: "shop-api", url: `https://${host}/me` });

describe("the owner's routes for secrets", () => {
  it("store, list and remove, and never give a value back", async () => {
    const s = await setup();
    const made = await s.store();
    expect(made.status).toBe(200);
    expect(made.headers.get("cache-control")).toBe("no-store");
    const listed = await s.owner("GET", "/api/secrets");
    expect(listed.json).toMatchObject({ canStore: true, problem: null, secrets: [{ name: "shop-api", hosts: [host], projects: [PROJECT], tokens: false }] });
    expect(JSON.stringify([made.json, listed.json])).not.toContain(VALUE);
    expect((await s.owner("DELETE", "/api/secrets/shop-api")).status).toBe(200);
    expect((await s.owner("DELETE", "/api/secrets/shop-api")).status).toBe(404);
  });

  it.skipIf(process.platform === "win32")("say which listed program is no longer the one the owner listed, and how", async () => {
    const s = await setup();
    const bin = tmp("bin");
    const program = join(bin, "shopcli");
    writeFileSync(program, "#!/bin/sh\necho one\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const listed = async () => (await s.owner("GET", "/api/secrets")).json.secrets[0];
    try {
      const refused = await s.store({ programs: ["shopcli"], env: "SHOP_TOKEN" });
      expect(refused).toMatchObject({ status: 400, json: { error: expect.stringContaining("trustPrograms") } });
      expect((await s.store({ programs: ["shopcli"], env: "SHOP_TOKEN", trustPrograms: true })).status).toBe(200);
      expect(await listed()).toMatchObject({ files: [{ name: "shopcli", path: program }], changed: [] });
      writeFileSync(program, "#!/bin/sh\necho two\n");
      expect((await listed()).changed).toEqual([{ program: "shopcli", path: program, what: "its content is different, at the same size" }]);
      rmSync(program);
      mkdirSync(program);
      expect((await listed()).changed[0].what).toContain("is not a file");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("answer the owner only", async () => {
    const s = await setup();
    await s.store();
    const token = await s.named("ant");
    for (const [method, path, body] of [["GET", "/api/secrets", undefined], ["PUT", "/api/secrets/x-key", { value: VALUE, hosts: [host] }], ["DELETE", "/api/secrets/shop-api", undefined]] as const) expect((await s.api(token, method, path, body)).status, method).toBe(403);
    expect((await s.api("wrong", "GET", "/api/secrets")).status).toBe(401);
    expect(s.secrets.store.list()).toHaveLength(1);
  });

  it("take no value over a connection that is not encrypted, and say what was wrong without the value", async () => {
    const s = await setup();
    const body = { value: VALUE, hosts: [host] };
    expect((await s.owner("PUT", "/api/secrets/a", body, { "x-forwarded-proto": "http" })).status).toBe(403);
    expect((await s.owner("PUT", "/api/secrets/a", body, { "x-forwarded-for": "10.0.0.8" })).status).toBe(403);
    expect((await s.owner("PUT", "/api/secrets/a", body, { "x-forwarded-proto": "https" })).status).toBe(200);
    const wrong = await s.owner("PUT", "/api/secrets/b", { ...body, hosts: ["localhost"] });
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(wrong.json)).not.toContain(VALUE);
  });

  it.runIf(jailAvailable())("store and offer nothing where anyone on the computer counts as the owner", async () => {
    const s = await setup(false);
    expect((await s.store()).status).toBe(409);
    expect((await s.owner("GET", "/api/secrets")).json).toMatchObject({ canStore: false, problem: expect.stringContaining("server.auth") });
    s.secrets.store.set("shop-api", { value: VALUE, hosts: [host], projects: [PROJECT] });
    const from = await s.say(await s.chat(), "hello");
    await s.finished(from);
    expect(s.offered()).not.toContain("secret_request");
  });
});

describe.runIf(jailAvailable())("a chat that uses a secret", () => {
  it("changes nothing until one is stored for it", async () => {
    const s = await setup();
    const id = await s.chat();
    await s.finished(await s.say(id, "hello"));
    const before = s.offered();
    expect(before).not.toContain("secret_request");
    await s.store({ projects: ["other"] });
    await s.finished(await s.say(id, "hello"));
    expect(s.offered()).toEqual(before);
    await s.store();
    await s.finished(await s.say(id, "hello"));
    expect(s.offered()).toEqual([...before, "secret_request", "run_with_secret"]);
    await s.owner("POST", `/api/chats/${id}/mode`, { mode: "plan" });
    await s.finished(await s.say(id, "hello"));
    expect(s.offered()).not.toContain("secret_request");
  });

  it("asks the owner each time, names the use on the timeline, and holds the value nowhere", async () => {
    const s = await setup();
    await s.store();
    const ant = await s.named("ant");
    const id = await s.chat();
    s.play([ask(), ask()]);
    const from = await s.say(id, `use it, not ${VALUE} itself`);
    const first = await s.question(from);
    expect(first).toMatchObject({ command: `use secret shop-api: GET https://${host}/me`, tier: "publish", everyTime: true });
    expect(hits).toBe(0);
    expect((await s.api(ant, "POST", `/api/chats/${id}/approvals/${first.id}`, { decision: "once" })).status).toBe(403);
    expect((await s.owner("POST", `/api/chats/${id}/approvals/${first.id}`, { decision: "always" })).status).toBe(200);
    const second = await s.until(() => s.events.slice(from).filter((e) => e.type === "approval")[1]);
    expect(hits).toBe(1);
    await s.owner("POST", `/api/chats/${id}/approvals/${second.id}`, { decision: "deny" });
    await s.finished(from);
    expect(hits).toBe(1);
    expect(s.events.slice(from).filter((e) => e.type === "secret")).toEqual([{ type: "secret", name: "shop-api", use: `GET https://${host}/me` }]);
    const seen = JSON.stringify([s.events, s.sent, (await s.owner("GET", `/api/chats/${id}`)).json]);
    expect(seen).toContain(`welcome ${HIDDEN}`);
    expect(seen).toContain(`not ${HIDDEN} itself`);
    expect(seen).not.toContain(VALUE);
    for (const file of [...filesUnder(s.dataDir), ...filesUnder(s.home)]) expect(readFileSync(file, "latin1").includes(VALUE), file).toBe(false);
  });

  it("does not offer it once a named token wrote in the chat, unless the owner allowed tokens", async () => {
    const s = await setup();
    await s.store();
    const ant = await s.named("ant");
    const id = await s.chat();
    await s.finished(await s.say(id, "hello", ant));
    expect(s.offered()).not.toContain("secret_request");
    await s.finished(await s.say(id, "hello"));
    expect(s.offered()).not.toContain("secret_request");
    await s.store({ tokens: true });
    await s.finished(await s.say(id, "hello"));
    expect(s.offered()).toContain("secret_request");
    await s.owner("DELETE", `/api/projects/${PROJECT}/tokens/ant`);
    s.play([]);
    const mine = await s.chat({ project: PROJECT });
    await s.finished(await s.say(mine, "hello"));
    expect(s.offered()).toContain("secret_request");
  }, 30_000);

  it("keeps a value that was typed before it was stored from the model, and from the timeline when the model says it", async () => {
    const s = await setup();
    const id = await s.chat();
    await s.finished(await s.say(id, `the key is ${VALUE}`));
    expect(JSON.stringify(s.sent.at(-1)!.messages)).toContain(VALUE);
    await s.store();
    s.play([{ content: `It was ${VALUE}.`, toolCalls: [] }]);
    const from = await s.say(id, "say it again");
    await s.finished(from);
    expect(JSON.stringify(s.sent.at(-1)!.messages)).toContain(`the key is ${HIDDEN}`);
    expect(JSON.stringify(s.sent.at(-1)!.messages)).not.toContain(VALUE);
    expect(JSON.stringify(s.events.slice(from))).toContain(`It was ${HIDDEN}.`);
    expect(JSON.stringify(s.events.slice(from))).not.toContain(VALUE);
  });

  it("masks what a file it is given holds, for the model and for the owner's view of the changes", async () => {
    const s = await setup();
    await s.store();
    const id = await s.chat();
    s.play([call("run_command", { command: "node made.js" })]);
    const { sandbox } = (s.chats as unknown as { live: Map<string, { sandbox: { path: string } }> }).live.get(id)!;
    writeFileSync(join(sandbox.path, ".env"), `TOKEN=${VALUE}\n`);
    writeFileSync(join(sandbox.path, "made.js"), 'console.log(require("fs").readFileSync(".env", "utf8"))');
    await s.finished(await s.say(id, "look at @.env"));
    const seen = JSON.stringify([s.sent, s.events, await s.chats.diff(id)]);
    expect(seen).toContain(`TOKEN=${HIDDEN}`);
    expect(seen).not.toContain(VALUE);
  });
});

describe("a scheduled job that uses a secret", () => {
  const job = { name: "sync", prompt: "go", every: "daily", time: "09:00" } as const;

  it("may when the owner named the job, and not when it only reads", async () => {
    const s = await setup();
    const full = s.assistant.scheduler.add({ ...job, access: "full" });
    const reading = s.assistant.scheduler.add({ ...job, name: "look", access: "read" });
    const other = s.assistant.scheduler.add({ ...job, name: "other", access: "full" });
    await s.store({ projects: [], jobs: [full.id, reading.id] });
    s.play([ask()]);
    await s.assistant.scheduler.fire(full.id);
    expect(s.offered()).toContain("secret_request");
    expect(hits).toBe(1);
    for (const id of [reading.id, other.id]) {
      await s.assistant.scheduler.fire(id);
      expect(s.offered(), id).not.toContain("secret_request");
    }
    expect(hits).toBe(1);
  });

  it("asks for a secret of its project, also with full access, unless the owner named that secret for this job", async () => {
    const s = await setup();
    await s.store();
    s.play([ask()]);
    const unnamed = s.assistant.scheduler.add({ ...job, access: "full", project: PROJECT });
    await s.assistant.scheduler.fire(unnamed.id);
    expect(s.offered()).toContain("secret_request");
    expect(hits).toBe(0);
    const named = s.assistant.scheduler.add({ ...job, name: "named", access: "full", project: PROJECT, secrets: ["shop-api"] });
    await s.assistant.scheduler.fire(named.id);
    expect(hits).toBe(1);
    await s.store({ projects: ["other"] });
    await s.assistant.scheduler.fire(named.id);
    expect(s.offered()).not.toContain("secret_request");
    expect(hits).toBe(1);
  });

  it.each(["full", "ask"] as const)("takes only the owner's own answer on the phone (access: %s)", async (access) => {
    const s = await setup();
    await s.store();
    s.play([ask()]);
    const confirm = vi.spyOn(s.assistant.telegram, "confirm").mockResolvedValue(true);
    await s.assistant.scheduler.fire(s.assistant.scheduler.add({ ...job, access, project: PROJECT }).id);
    expect(hits).toBe(1);
    expect(confirm.mock.calls.map(([, , options]) => options)).toEqual([{ ownerOnly: true }]);
  });

  it("keeps running its other commands unasked with full access", async () => {
    const s = await setup();
    await s.store();
    const full = s.assistant.scheduler.add({ ...job, access: "full", project: PROJECT });
    s.play([call("run_command", { command: "sh -c 'echo ran-unasked'" })]);
    await s.assistant.scheduler.fire(full.id);
    expect(JSON.stringify(s.sent.at(-1)!.messages)).toContain("ran-unasked");
  });

  it("can name a secret only with full access, and only by a secret's name", async () => {
    const { scheduler } = (await setup()).assistant;
    expect(() => scheduler.add({ ...job, access: "ask", secrets: ["shop-api"] })).toThrow("Only a job with full access");
    expect(() => scheduler.add({ ...job, secrets: ["shop-api"] })).toThrow("Only a job with full access");
    expect(() => scheduler.add({ ...job, access: "full", secrets: ["../x"] })).toThrow("names of stored secrets");
    expect(() => scheduler.add({ ...job, access: "full", secrets: "shop-api" })).toThrow("names of stored secrets");
  });

  it("is set up with a question that lists its secrets, and says which it uses without asking", async () => {
    const s = await setup();
    await s.store();
    const questions: { reason: string; tier?: string }[] = [];
    const tool = scheduleTools(s.assistant.scheduler, undefined, PROJECT, undefined, undefined, () => s.secrets.forJobsOf(PROJECT, false)).find((each) => each.spec.name === "schedule_job")!;
    const make = (changed: Record<string, unknown>) => tool.run({ ...job, access: "full", ...changed }, { root: s.folder, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1_000, approve: async (req) => (questions.push(req), true) });
    expect((await make({})).ok).toBe(true);
    expect(questions[0]!.reason).toContain(`It asks you before each use of these stored secrets: "shop-api" for requests to ${host}.`);
    expect((await make({ name: "free", secrets: ["shop-api"] })).ok).toBe(true);
    expect(questions[1]!.reason).toContain(`It uses these stored secrets WITHOUT asking you, each time it runs: "shop-api" for requests to ${host}.`);
    expect(questions[1]!.tier).toBe("publish");
    expect(s.assistant.scheduler.list().map((each) => each.secrets)).toEqual([undefined, ["shop-api"]]);
    expect((await make({ secrets: ["other-key"] })).output).toContain("No secret by that name");
    expect((await make({ secrets: ["shop-api"], access: "ask" })).output).toContain("Only a job with full access");
    expect(questions).toHaveLength(2);
  });

  it("asks the owner when its access is ask, and gets no when nobody answers", async () => {
    const s = await setup();
    const asking = s.assistant.scheduler.add({ ...job, access: "ask" });
    await s.store({ projects: [], jobs: [asking.id] });
    s.play([ask()]);
    await s.assistant.scheduler.fire(asking.id);
    expect(s.offered()).toContain("secret_request");
    expect(hits).toBe(0);
  });

  it("names a stored value the model writes in a command by its name, in the app that asks", async () => {
    const s = await setup();
    await s.store();
    const questions: string[] = [];
    s.assistant.useApprover({ reachable: () => true, channel: () => "matrix", confirm: async (question) => (questions.push(question), { yes: false, who: "ann" }) });
    s.play([call("run_command", { command: `uname ${VALUE}` })]);
    await s.assistant.scheduler.fire(s.assistant.scheduler.add({ ...job, access: "ask" }).id);
    expect(questions).toEqual([expect.stringContaining(`uname ${HIDDEN}`)]);
    expect(questions.join()).not.toContain(VALUE);
  });

  it("asks without the value on the phone too, about a chat there", async () => {
    const s = await setup();
    await s.store();
    const { telegram } = s.assistant;
    writeFileSync(join(s.home, "telegram.json"), JSON.stringify({ token: "stand-in", allowed: [{ id: 7, name: "ann" }], access: "ask" }));
    const asked = vi.spyOn(telegram, "confirm").mockResolvedValue(false);
    vi.spyOn(telegram as unknown as { api: () => Promise<unknown> }, "api").mockResolvedValue({});
    s.play([call("run_command", { command: `uname ${VALUE}` })]);
    await telegram.receive({ chat: { id: 7 }, text: "go" });
    expect(asked.mock.calls.map(([question]) => question)).toEqual([expect.stringContaining(`uname ${HIDDEN}`)]);
  });
});

describe.runIf(jailAvailable())("a task that uses a secret", () => {
  const options = { skill: "code", interactive: true, review: false, project: PROJECT } as const;
  const approve = async (s: Awaited<ReturnType<typeof setup>>, id: string, decision: string) => {
    const asked = await s.until(() => s.tasks.get(id)!.events.find((e) => e.type === "approval"));
    expect(asked).toMatchObject({ tier: "publish" });
    return s.owner("POST", `/api/tasks/${id}/approvals/${(asked as { id: string }).id}`, { decision });
  };

  it("names the use on the timeline and in the action log, and holds the value nowhere", async () => {
    const s = await setup();
    await s.store();
    s.play([ask(), call("write_file", { path: "note.txt", content: "done" })]);
    const { id } = s.tasks.create(`use the key, not ${VALUE}`, options);
    expect((await approve(s, id, "once")).status).toBe(200);
    const task = await s.taskDone(id);
    expect(task.status).toBe("awaiting_approval");
    expect(hits).toBe(1);
    expect(task.events.filter((e) => e.type === "secret")).toEqual([{ type: "secret", at: expect.any(String), name: "shop-api", use: `GET https://${host}/me` }]);
    expect(s.tasks.actionsOf(id)).toContainEqual(expect.objectContaining({ action: "use secret", detail: "shop-api", tier: "publish" }));
    s.play([]);
    s.tasks.message(id, `again with ${VALUE}`);
    await s.taskDone(id);
    const seen = JSON.stringify([s.tasks.get(id), s.sent, s.tasks.actionsOf(id)]);
    expect(seen).toContain(`again with ${HIDDEN}`);
    expect(seen).not.toContain(VALUE);
    for (const file of filesUnder(s.dataDir)) expect(readFileSync(file, "latin1").includes(VALUE), file).toBe(false);
  });

  it.each(["read-only", "workspace-write"] as const)("is not offered it when it is limited to %s", async (tier) => {
    const s = await setup();
    await s.store();
    await s.taskDone(s.tasks.create("go", { ...options, interactive: false, tier }).id);
    expect(s.offered()).toContain("read_file");
    expect(s.offered()).not.toContain("secret_request");
    expect(s.offered()).not.toContain("run_with_secret");
  });

  it("is not offered it when a named token started it or wrote to it, or in another project", async () => {
    const s = await setup();
    await s.store();
    await s.named("ant");
    await s.taskDone(s.tasks.create("go", options, { kind: "named", name: "ant" }).id);
    expect(s.offered()).not.toContain("secret_request");
    const { id } = s.tasks.create("go", options);
    await s.taskDone(id);
    expect(s.offered()).toContain("secret_request");
    s.tasks.message(id, "more", "ant", false, "ant");
    await s.taskDone(id);
    expect(s.offered()).not.toContain("secret_request");
    const { project: _project, ...without } = options;
    await s.taskDone(s.tasks.create("go", without).id);
    expect(s.offered()).not.toContain("secret_request");
  }, 30_000);

  it("shows a paired phone the question without the value, takes no yes from it, and is over for it when it signs out", async () => {
    const s = await setup();
    await s.store({ tokens: true });
    const pair = async () => {
      const { code } = (await s.owner("POST", "/api/pairing", {})).json;
      return (await s.api("", "POST", "/api/pair", { code })).json as { name: string; token: string };
    };
    const phone = await pair();
    await s.owner("POST", `/api/projects/${PROJECT}/tokens`, { name: phone.name });
    s.play([ask()]);
    const by = { kind: "named", name: phone.name } as const;
    const { id } = s.tasks.create(`use it, not ${VALUE}`, options, by);
    const asked = (await s.until(() => s.tasks.get(id)!.events.find((e) => e.type === "approval"))) as { id: string };
    const seen = await s.api(phone.token, "GET", `/api/tasks/${id}`);
    expect(JSON.stringify(seen.json)).toContain(`use it, not ${HIDDEN}`);
    expect(JSON.stringify(seen.json)).toContain("use secret shop-api");
    expect(JSON.stringify(seen.json)).not.toContain(VALUE);
    expect((await s.api(phone.token, "POST", `/api/tasks/${id}/approvals/${asked.id}`, { decision: "once" })).status).toBe(403);
    expect((await s.api(phone.token, "GET", "/api/secrets")).status).toBe(403);
    expect(hits).toBe(0);
    await s.owner("POST", `/api/tasks/${id}/approvals/${asked.id}`, { decision: "deny" });
    await s.taskDone(id);
    expect((await s.api(phone.token, "POST", "/api/unpair")).status).toBe(200);
    expect((await s.api(phone.token, "GET", `/api/tasks/${id}`)).status).toBe(401);
    s.play([]);
    expect(await s.offeredTo(() => s.tasks.message(id, "more").id)).not.toContain("secret_request");
    const next = await pair();
    expect(next.name).toBe(phone.name);
    expect((await s.api(next.token, "GET", `/api/tasks/${id}`)).status).not.toBe(200);
    expect((await s.owner("GET", "/api/secrets")).json.secrets).toHaveLength(1);
    expect(await s.offeredTo(() => s.tasks.create("go", options).id)).toContain("secret_request");
  });

  it("loses it when its token loses the project", async () => {
    const s = await setup();
    await s.store({ tokens: true });
    await s.named("ant");
    const { id } = s.tasks.create("go", options, { kind: "named", name: "ant" });
    await s.taskDone(id);
    expect(s.offered()).toContain("secret_request");
    await s.owner("DELETE", `/api/projects/${PROJECT}/tokens/ant`);
    s.tasks.message(id, "more");
    await s.taskDone(id);
    expect(s.offered()).not.toContain("secret_request");
  });
});

describe.runIf(jailAvailable())("programs that run outside the sandbox while a secret is stored", () => {
  const look = (dir: string) => `const fs = require("fs"); for (const p of ${JSON.stringify([join(dir, "secrets", "key"), join(dir, "secrets", "store.json")])}) { try { console.log("read " + fs.readFileSync(p, "utf8")); } catch (e) { console.log("hidden " + e.code); } }`;

  it("cannot read the store as a training run or a delegated program", async () => {
    const s = await setup();
    await s.store();
    const runs = new RunStore({ dataDir: tmp("runs"), resolveRepo: () => s.folder, trackers: () => ({}), alerts: new Alerts(() => []) });
    const run = runs.start({ name: "look", command: [process.execPath, "-e", look(s.dataDir)] });
    await s.until(() => runs.get(run.id).status !== "running");
    expect(runs.get(run.id).status).toBe("finished");
    expect(runs.logTail(run.id)).toMatch(/hidden (ENOENT|EPERM)\s+hidden (ENOENT|EPERM)/);
    const delegated = await runDelegate({ name: "fake", command: process.execPath, args: ["-e", look(s.dataDir)], description: "" }, "x", s.folder);
    expect(delegated.output).toMatch(/hidden (ENOENT|EPERM)\s+hidden (ENOENT|EPERM)/);
  });

  it.runIf(process.platform === "linux")("cannot move the folder away, read a sign-in, or write one", async () => {
    const s = await setup();
    await s.store();
    protectFromJail(s.dataDir);
    const outer = tmp("outer");
    const inner = join(outer, "app");
    mkdirSync(inner);
    const nested = new SecretStore(inner, () => true);
    nested.set("shop-api", { value: VALUE, hosts: [host] });
    const sh = (command: string) => {
      const { file, args, done } = shield("/bin/sh", ["-c", command], s.folder);
      try {
        return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      } finally {
        done();
      }
    };
    expect(sh(`cat ${s.auth.ownerTokenPath}; echo x > ${s.auth.ownerTokenPath}; rm -f ${s.auth.ownerTokenPath}; echo end`)).toBe("end\n");
    expect(statSync(s.auth.ownerTokenPath).size).toBeGreaterThan(10);
    sh(`mv ${nested.folder} ${outer}/a; mv ${inner} ${outer}/b; mv ${outer} ${base}/c; echo end`);
    expect(existsSync(join(nested.folder, "key"))).toBe(true);
    expect(existsSync(join(outer, "b"))).toBe(false);
    expect(sh(`touch ${s.folder}/still-writable && echo yes`)).toBe("yes\n");
  });
});
