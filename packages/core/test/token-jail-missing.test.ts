import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { NO_JAIL } from "../src/jail.js";
import type { Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task } from "../src/tasks.js";

vi.mock("../src/jail.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/jail.js")>()), jailAvailable: () => false }));

const MARKER = "ran-outside.txt";
const SCRIPT = `require("fs").writeFileSync(${JSON.stringify(MARKER)}, "yes"); console.log("SCRIPT RAN")`;
const NAMED_TOKEN = "ant";
const POLL_MS = 10;

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-nojail-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: `${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }] });

function repo(): string {
  const dir = tmp("repo");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

function scripted() {
  let commandResult = "";
  const turn: TurnFn = async (req) => {
    const results = req.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    if (results.length === 0) return call("write_file", { path: "p.js", content: SCRIPT });
    if (results.length === 1) return call("run_command", { command: "node p.js" });
    commandResult = results[1]!;
    return { content: "Finished.", toolCalls: [] };
  };
  return { turn, commandResult: () => commandResult };
}

async function registry(): Promise<Registry> {
  const reg = new Registry(normalizeConfig({ providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker", "overseer"], skills: ["code"] } } }), async () => ["m"]);
  await reg.refresh();
  return reg;
}

async function chatRun(by?: string): Promise<{ result: string; ranOutside: boolean }> {
  const folder = repo();
  const home = tmp("home");
  const model = scripted();
  const chats = new ChatService({ registry: await registry(), turn: model.turn, home, sandboxDir: join(home, "s"), repos: () => [{ name: "app", path: folder }], resolveRepo: () => folder });
  const chat = await chats.create({ ...(by === undefined ? {} : { by }) });
  await chats.ask(chat.id, "go", by);
  const sandbox = (chats as unknown as { live: Map<string, { sandbox: { path: string } }> }).live.get(chat.id)!.sandbox.path;
  return { result: model.commandResult(), ranOutside: existsSync(join(sandbox, MARKER)) };
}

function waitForTask(tasks: TaskStore, id: string): Promise<Task> {
  return new Promise((resolve) => {
    const check = () => {
      const task = tasks.get(id)!;
      if (task.status !== "queued" && task.status !== "running") resolve(task);
      else setTimeout(check, POLL_MS);
    };
    check();
  });
}

describe("with no jail on this machine", () => {
  it("a named token's chat refuses to run commands instead of running them unjailed", async () => {
    const { result, ranOutside } = await chatRun(NAMED_TOKEN);
    expect(result).toContain(NO_JAIL);
    expect(ranOutside).toBe(false);
  });

  it("an owner's chat still runs them as before", async () => {
    const { result, ranOutside } = await chatRun();
    expect(result).toContain("SCRIPT RAN");
    expect(ranOutside).toBe(true);
  });

  it("an interactive task a named token started refuses them too", async () => {
    const model = scripted();
    const tasks = new TaskStore(await registry(), async () => '{"verdict":"approve","notes":""}', tmp("data"), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn: model.turn, workspace: repo(), sandboxDir: join(tmp("home"), "s") });
    const task = tasks.create("go", { skill: "code", interactive: true, review: false }, { kind: "named", name: NAMED_TOKEN });
    await waitForTask(tasks, task.id);
    expect(model.commandResult()).toContain(NO_JAIL);
  });
});
