import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import type { ContainerRuntime } from "../src/containers.js";
import type { ChatFn, Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { isPublishCommand } from "../src/safety.js";
import { approvalKey } from "../src/chat.js";
import { createApp } from "../src/server.js";
import { jailAvailable } from "../src/jail.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type RemoteApprover, type Task, type TaskEvent, type TaskOptions } from "../src/tasks.js";
import { splitCommand } from "../src/tools.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const FAKE_RUNTIME = fileURLToPath(new URL("./fixtures/fake-runtime.mjs", import.meta.url));

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-safety-repo-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "sum.js"), "exports.sum = (a, b) => a - b;\n");
  writeFileSync(join(dir, "make.js"), 'require("fs").writeFileSync("made.txt", "made");\n');
  writeFileSync(join(dir, "hang.js"), "setTimeout(() => {}, 60000);\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

type Step = [string, Record<string, unknown>];
const call = ([name, args]: Step): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const scripted = (steps: Step[]): TurnFn => async (req) => {
  const done = req.messages.filter((m) => m.role === "tool").length;
  return done < steps.length ? call(steps[done]!) : { content: "Finished.", toolCalls: [] };
};

const READ: Step = ["read_file", { path: "sum.js" }];
const EDIT: Step = ["edit_file", { path: "sum.js", old_text: "a - b", new_text: "a + b" }];
const run = (command: string): Step => ["run_command", { command }];

async function setup(steps: Step[], dataDir = mkdtempSync(join(tmpdir(), "annex-safety-data-")), runtime?: ContainerRuntime) {
  const workspace = repo();
  const cfg = normalizeConfig({
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } },
  });
  const reg = new Registry(cfg, async () => ["coder"]);
  await reg.refresh();
  const chat: ChatFn = async () => '{"verdict":"approve","notes":"ok"}';
  const store = new TaskStore(reg, chat, dataDir, DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 2, maxConcurrency: 1 }, {
    turn: scripted(steps),
    workspace,
    sandboxDir: mkdtempSync(join(tmpdir(), "annex-safety-sbx-")),
    ...(runtime ? { detectRuntime: async () => runtime } : {}),
  });
  return { store, workspace, dataDir, reg, cfg };
}

const until = async <T>(fn: () => T | undefined | false): Promise<T> => {
  for (let i = 0; i < 6000; i++) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
};
const settled = (store: TaskStore, id: string) => until(() => (["queued", "running"].includes(store.get(id)!.status) ? undefined : store.get(id)!));
const tools = (t: Task) => t.events.filter((e): e is Extract<TaskEvent, { type: "tool" }> => e.type === "tool");
const approvals = (t: Task) => t.events.filter((e): e is Extract<TaskEvent, { type: "approval" }> => e.type === "approval");
const nextApproval = (store: TaskStore, id: string, count: number) => until(() => approvals(store.get(id)!)[count - 1]);
const worktree = (t: Task) => (t.events.find((e) => e.type === "sandbox") as { path: string }).path;
const CODE: TaskOptions = { skill: "code", review: false };

describe("commands that reach the network or publish", () => {
  it("are told apart from local ones", () => {
    const publish = ["git push origin main", "git fetch", "npm publish", "npm install left-pad", "npm ci", "curl https://example.com", "python3 -m pip install x", "cargo publish", "gh pr create", "npx something"];
    const local = ["git status", "git log -3", "npm test", "npm run build", "python3 -m pytest", "node make.js", "cargo test", "go test"];
    for (const c of publish) expect(isPublishCommand(splitCommand(c)), c).toBe(true);
    for (const c of local) expect(isPublishCommand(splitCommand(c)), c).toBe(false);
  });
});

describe("commands that reach the network or publish, behind a wrapper or a script name", () => {
  const publish = [
    "env curl https://x",
    "env -i FOO=1 curl https://x",
    "env -u HOME wget x",
    'env -S "curl https://x"',
    "sudo -u me npm publish",
    "nice -n 5 git push origin main",
    "nice -10 git push",
    "timeout 30 curl https://x",
    "timeout -s KILL 30s wget x",
    "nohup wget x",
    "command curl https://x",
    "exec curl https://x",
    "xargs -n 1 curl",
    "env timeout 5 nice curl x",
    "sh -c 'curl https://x'",
    'bash -lc "npm install left-pad"',
    "sh -c 'npm test && git push origin main'",
    "sh -c 'echo $(node fetch.js)'",
    "bash -c 'eval $CMD'",
    "npm run deploy",
    "npm run-script release",
    "npm run --silent publish:docs",
    "pnpm deploy",
    "pnpm run upload:assets",
    "pnpm --filter web release",
    "yarn publish:npm",
    "yarn run push-docs",
    "bun run release",
    "make publish",
    "make -C docs deploy",
    "python -m twine upload dist/x",
    "python3 -m twine check dist/x",
    "cargo publish",
    "gem push x.gem",
  ];
  const local = ["env FOO=1 node test.js", "npm run build", "npm run test", "make", "make test", "pnpm test", "yarn lint", "sh -c 'npm test'", "timeout 30 npm test", "xargs echo", "nice node make.js", "python3 -m pytest", "sh build.sh"];

  it("looks through env, xargs, sudo, nice, timeout, nohup, command, exec and sh -c to the program that runs", () => {
    for (const c of publish) expect(isPublishCommand(splitCommand(c)), c).toBe(true);
    for (const c of local) expect(isPublishCommand(splitCommand(c)), c).toBe(false);
  });

  it("finds the subcommand behind the program's own options", () => {
    const behindOptions = [
      "npm -w pkg publish",
      "npm --workspace=pkg publish",
      "npm --workspace pkg publish",
      "npm --prefix . publish",
      "npm -w x run deploy",
      "pnpm -C web publish",
      "yarn --cwd web publish",
      "cargo +nightly publish",
      "cargo --locked publish",
      "cargo -Z unstable-options publish",
      "pip --quiet install x",
      "pip3 --proxy http://p install x",
      "uv --quiet pip install x",
      "uv --directory sub pip install x",
      "go -C sub get x",
      "gem --verbose push x.gem",
      "git -C . push origin x",
      "git -c x=y push",
      "git -c credential.helper= push",
      "git --git-dir=.git push",
      "git --work-tree . push",
      "git -c alias.ship=push ship origin x",
      "git lfs push origin x",
      "python3 -mpip install x",
      "python -m uv pip install x",
      "python3 -m pip.__main__ install x",
      "mvn clean deploy",
      "gradle build publish",
    ];
    const stillLocal = ["npm -w pkg test", "npm --workspace=pkg run build", "cargo +nightly build", "cargo --locked test", "pip --quiet list", "go -C sub build", "git -C . status", "git -c core.pager=cat log", "gem --verbose list", "python3 -m pytest -q", "mvn clean test"];
    for (const c of behindOptions) expect(isPublishCommand(splitCommand(c)), c).toBe(true);
    for (const c of stillLocal) expect(isPublishCommand(splitCommand(c)), c).toBe(false);
  });

  it("remembers always for a package or git command as the whole command, never for the program", () => {
    for (const c of ["npm view left-pad", "cargo build", "pip list", "pip3 list", "gem list", "go build", "git status", "python3 -m pytest", "uv run x", "pnpm test", "yarn lint", "bun test", "poetry check", "mvn test", "gradle build"]) {
      expect(approvalKey(c), c).toBe(c);
    }
    expect(approvalKey("uname -s")).toBe("uname");
  });

  it("never remembers an always answer under a wrapper's name", async () => {
    const { store } = await setup([run("env FOO=1 node make.js"), run("env FOO=2 node make.js")]);
    const task = store.create("work", { ...CODE, interactive: true });
    store.answerApproval(task.id, (await nextApproval(store, task.id, 1)).id, "always");
    store.answerApproval(task.id, (await nextApproval(store, task.id, 2)).id, "deny");
    const done = await settled(store, task.id);
    expect(approvals(done).map((a) => a.command)).toEqual(["env FOO=1 node make.js", "env FOO=2 node make.js"]);
  });
});

describe("git under another spelling of its name", () => {
  const spellings = ["git.exe", "GIT", "Git.EXE", "git.cmd", "/usr/bin/git", "C:\\Git\\cmd\\git.exe"];

  it("is classed as a push like git", () => {
    for (const git of spellings) {
      expect(isPublishCommand([git, "push"]), git).toBe(true);
      expect(isPublishCommand(["env", git, "push"]), git).toBe(true);
      expect(isPublishCommand(["sh", "-c", `${git} push`]), git).toBe(true);
      expect(isPublishCommand([git, "status"]), git).toBe(false);
    }
  });

  it("is remembered as the whole command, so always for status never covers push", () => {
    for (const git of ["git.exe", "GIT", "Git.EXE", "git.cmd"]) {
      expect(approvalKey(`${git} status`), git).toBe(`${git} status`);
      expect(approvalKey(`${git} push`), git).not.toBe(approvalKey(`${git} status`));
    }
    expect(approvalKey("node.exe x.js")).toBe("node");
  });
});

describe("safety tiers on a coding job", () => {
  it("read-only: reads, and has no way to write or run anything", async () => {
    const { store } = await setup([READ, EDIT, run("node make.js")]);
    const done = await settled(store, store.create("look", { ...CODE, tier: "read-only" }).id);
    expect(tools(done).map((t) => t.ok)).toEqual([true, false, false]);
    expect(tools(done)[1]!.output).toMatch(/no tool called "edit_file"/);
    expect(readFileSync(join(worktree(done), "sum.js"), "utf8")).toContain("a - b");
    expect(store.actionsOf(done.id).filter((a) => a.who === "worker home/coder").map((a) => a.tier)).toEqual(["read-only", "workspace-write", "allowlisted"]);
  });

  it("workspace-write: edits files but runs no commands", async () => {
    const { store } = await setup([EDIT, run("node make.js")]);
    const done = await settled(store, store.create("fix", { ...CODE, tier: "workspace-write" }).id);
    expect(tools(done).map((t) => t.ok)).toEqual([true, false]);
    expect(readFileSync(join(worktree(done), "sum.js"), "utf8")).toContain("a + b");
  });

  it("commands: runs the allowlist, refuses others without asking, and asks about a push every time", async () => {
    const { store } = await setup([run("node make.js"), run("uname -s"), run("git push origin main"), run("git push origin main")]);
    const task = store.create("work", CODE);
    const first = await nextApproval(store, task.id, 1);
    expect(first).toMatchObject({ command: "git push origin main", tier: "publish" });
    store.answerApproval(task.id, first.id, "always");
    const second = await nextApproval(store, task.id, 2);
    store.answerApproval(task.id, second.id, "deny", "token laptop");
    const done = await settled(store, task.id);
    expect(tools(done).map((t) => t.ok)).toEqual([jailAvailable(), false, false, false]);
    expect(tools(done)[1]!.output).toMatch(/not on the allowed list/);
    expect(approvals(done)).toHaveLength(2);
    const answers = done.events.filter((e) => e.type === "approval_answer");
    expect(answers).toMatchObject([{ decision: "once", by: "owner" }, { decision: "deny", by: "token laptop" }]);
  });

  it("ask: puts a command outside the allowlist to the owner and remembers always for it", async () => {
    const { store } = await setup([run("uname -s"), run("uname -a")]);
    const task = store.create("work", { ...CODE, interactive: true });
    store.answerApproval(task.id, (await nextApproval(store, task.id, 1)).id, "always");
    const done = await settled(store, task.id);
    expect(approvals(done)).toHaveLength(1);
    expect(tools(done).map((t) => t.ok)).toEqual([true, true]);
    expect(store.actionsOf(done.id).find((a) => a.action === "allowed")?.result).toMatch(/without asking/);
  });
});

describe("approvals by phone", () => {
  const phone = (answer: boolean, calls: string[], who = "123456789012345678"): RemoteApprover => ({
    reachable: () => true,
    channel: () => "discord",
    confirm: async (q) => (calls.push(q), { yes: answer, who }),
  });

  it("asks the phone for the owner alone when the command reaches the network or publishes", async () => {
    const { store } = await setup([run("uname -s"), run("git push origin main")]);
    const ownerOnly: boolean[] = [];
    store.setRemoteApprover({ reachable: () => true, channel: () => "telegram", confirm: async (_q, _s, onlyOwner) => (ownerOnly.push(onlyOwner), { yes: false, who: "ann" }) });
    await settled(store, store.create("work", { ...CODE, tier: "ask" }).id);
    expect(ownerOnly).toEqual([false, true]);
  });

  it("records which paired person answered", async () => {
    const { store } = await setup([run("git push origin main")]);
    store.setRemoteApprover({ reachable: () => true, channel: () => "telegram", confirm: async () => ({ yes: false, who: "ann" }) });
    const done = await settled(store, store.create("publish it", CODE).id);
    expect(done.events.find((e) => e.type === "approval_answer")).toMatchObject({ decision: "deny", by: "telegram ann" });
    expect(store.actionsOf(done.id).find((a) => a.action === "answer")).toMatchObject({ who: "telegram ann", result: "denied" });
  });

  it("lets a web answer and a phone answer race: the first wins, and the phone stops asking", async () => {
    const { store } = await setup([run("git push origin main")]);
    let phoneSignal: AbortSignal | undefined;
    let phoneAnswers: (a: { yes: boolean; who: string }) => void = () => undefined;
    store.setRemoteApprover({
      reachable: () => true,
      channel: () => "telegram",
      confirm: (_q, signal) => {
        phoneSignal = signal;
        return new Promise((resolve) => (phoneAnswers = resolve));
      },
    });
    const task = store.create("publish it", CODE);
    const asked = await nextApproval(store, task.id, 1);
    await until(() => phoneSignal);
    store.answerApproval(task.id, asked.id, "deny", "token laptop");
    expect(phoneSignal!.aborted).toBe(true);
    phoneAnswers({ yes: true, who: "ann" });
    const done = await settled(store, task.id);
    const answers = done.events.filter((e) => e.type === "approval_answer");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ decision: "deny", by: "token laptop" });
    expect(tools(done)[0]!.ok).toBe(false);
  });

  it("asks Discord or Telegram for a job nobody watches, and the first answer wins", async () => {
    const { store } = await setup([run("git push origin main")]);
    const asked: string[] = [];
    store.setRemoteApprover(phone(false, asked));
    const done = await settled(store, store.create("publish it", CODE).id);
    expect(asked[0]).toContain("git push origin main");
    expect(done.events.find((e) => e.type === "approval_answer")).toMatchObject({ decision: "deny", by: "discord 123456789012345678" });
    expect(store.actionsOf(done.id).find((a) => a.action === "answer")).toMatchObject({ who: "discord 123456789012345678", result: "denied", tier: "publish" });
  });

  it("leaves a job with a terminal attached to the terminal", async () => {
    const { store } = await setup([run("git push origin main")]);
    const asked: string[] = [];
    store.setRemoteApprover(phone(true, asked));
    const task = store.create("publish it", { ...CODE, interactive: true });
    store.answerApproval(task.id, (await nextApproval(store, task.id, 1)).id, "deny");
    await settled(store, task.id);
    expect(asked).toEqual([]);
  });
});

describe("what only the owner token may do", () => {
  const ask = (app: ReturnType<typeof createApp>, token: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://127.0.0.1:4400${path}`, { method: "POST", headers: { host: "127.0.0.1:4400", authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));

  it("refuses a named token for pull requests, pushes, review comments and network or publish approvals, and lets it answer the rest", async () => {
    const env = await setup([run("uname -s"), run("git push origin main")]);
    const auth = new Auth(env.dataDir);
    const laptop = auth.createToken("laptop").token;
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const app = createApp(env.cfg, env.reg, env.store, auth);
    const task = env.store.create("work", { ...CODE, interactive: true });
    const outside = await nextApproval(env.store, task.id, 1);
    expect((await ask(app, laptop, `/api/tasks/${task.id}/approvals/${outside.id}`, { decision: "once" })).status).toBe(200);
    const publish = await nextApproval(env.store, task.id, 2);
    expect(publish.tier).toBe("publish");
    const refused = await ask(app, laptop, `/api/tasks/${task.id}/approvals/${publish.id}`, { decision: "once" });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toMatch(/owner token/);
    expect((await ask(app, owner, `/api/tasks/${task.id}/approvals/${publish.id}`, { decision: "deny" })).status).toBe(200);
    await settled(env.store, task.id);
    for (const path of [`/api/tasks/${task.id}/pr`, `/api/tasks/${task.id}/pr/comments`]) {
      const res = await ask(app, laptop, path, path.endsWith("comments") ? { ids: ["review-1"] } : {});
      expect(res.status, path).toBe(403);
    }
    expect(env.store.actionsOf(task.id).some((a) => a.action === "pull request")).toBe(false);
  });
});

describe("the action log", () => {
  it("records who did what, when and with what result, append-only on disk, and serves it over HTTP", async () => {
    const env = await setup([READ, EDIT]);
    const auth = new Auth(env.dataDir);
    const laptop = auth.createToken("laptop").token;
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const app = createApp(env.cfg, env.reg, env.store, auth);
    const task = env.store.create("fix", CODE);
    await settled(env.store, task.id);
    const file = join(env.dataDir, "actions", `${task.id}.jsonl`);
    const before = readFileSync(file, "utf8");
    const approveAs = (token: string) => app.fetch(new Request(`http://127.0.0.1:4400/api/tasks/${task.id}/approve`, { method: "POST", headers: { host: "127.0.0.1:4400", authorization: `Bearer ${token}` } }));
    expect((await approveAs(laptop)).status).toBe(403);
    expect((await approveAs(owner)).status).toBe(200);
    expect(readFileSync(file, "utf8").startsWith(before)).toBe(true);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const listed = await app.fetch(new Request(`http://127.0.0.1:4400/api/tasks/${task.id}/actions`, { headers: { host: "127.0.0.1:4400", authorization: `Bearer ${laptop}` } }));
    const { actions } = (await listed.json()) as { actions: { who: string; action: string; tier: string | null; result: string; at: string }[] };
    expect(actions.map((a) => [a.who, a.action, a.tier, a.result])).toEqual([
      ["worker home/coder", "read_file", "read-only", "ok"],
      ["worker home/coder", "edit_file", "workspace-write", "ok"],
      ["owner", "approve", null, "approved"],
    ]);
    expect(actions.every((a) => !Number.isNaN(Date.parse(a.at)))).toBe(true);
    const missing = await app.fetch(new Request("http://127.0.0.1:4400/api/tasks/nope/actions", { headers: { host: "127.0.0.1:4400", authorization: `Bearer ${laptop}` } }));
    expect(missing.status).toBe(404);
  });

  it("keeps the log of a task across a restart", async () => {
    const env = await setup([READ]);
    const task = env.store.create("look", CODE);
    await settled(env.store, task.id);
    env.store.reject(task.id);
    const again = new TaskStore(env.reg, async () => "", env.dataDir);
    expect(again.actionsOf(task.id).map((a) => a.action)).toEqual(["read_file", "reject"]);
  });
});

describe("stop", () => {
  it("kills the job and sweeps its containers", async () => {
    const state = mkdtempSync(join(tmpdir(), "annex-safety-rt-"));
    const runtime: ContainerRuntime = { name: "docker", command: process.execPath, prefix: [FAKE_RUNTIME, state] };
    const { store } = await setup([run("node hang.js")], undefined, runtime);
    const task = store.create("hang", { ...CODE, container: true, interactive: true });
    const log = join(state, "calls.jsonl");
    const calls = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
    await until(() => {
      try {
        return calls().some((c) => c[0] === "run");
      } catch {
        return false;
      }
    });
    const stopped = store.stop(task.id, "token phone");
    expect(stopped.status).toBe("stopped");
    await until(() => calls().some((c) => c[0] === "ps" && c.includes(`label=annex.task=${task.id}`)));
    await until(() => calls().some((c) => c[0] === "rm"));
    expect(store.actionsOf(task.id).find((a) => a.action === "stop")).toMatchObject({ who: "token phone", result: "stopped" });
  });
});
