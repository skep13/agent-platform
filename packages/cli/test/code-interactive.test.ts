import { serve } from "@hono/node-server";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Auth } from "../../core/src/auth.js";
import { ChatService } from "../../core/src/chat-service.js";
import { normalizeConfig } from "../../core/src/config.js";
import type { Turn, TurnFn } from "../../core/src/llm.js";
import { Registry } from "../../core/src/registry.js";
import { createApp } from "../../core/src/server.js";
import { TaskStore } from "../../core/src/tasks.js";
import { parseInvocation } from "../src/args.js";
import type { TypedLines } from "../src/ask.js";
import { run } from "../src/cli.js";

const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

/** Writes greet.txt when asked for a greeting, or bye.txt for a farewell, then says so. */
const coder: TurnFn = async (req) => {
  const lastUser = req.messages.map((m) => m.role).lastIndexOf("user");
  const done = req.messages.slice(lastUser).filter((m) => m.role === "tool").length;
  const asked = String(req.messages[lastUser]!.content);
  if (asked.includes("machine") && done === 0) return { content: "", toolCalls: [{ id: "r", name: "run_command", arguments: JSON.stringify({ command: "uname -a" }) }] };
  const path = asked.includes("farewell") ? "bye.txt" : "greet.txt";
  if (done === 0) return { content: "", toolCalls: [{ id: "w", name: "write_file", arguments: JSON.stringify({ path, content: "hello\n" }) }] } satisfies Turn;
  req.onText?.("Added greet.txt.");
  return { content: "Added greet.txt.", toolCalls: [] };
};

let server: Server;
let url: string;
let token: string;

beforeAll(async () => {
  const dataDir = tempDir("annex-cli-code-data-");
  const home = tempDir("annex-cli-code-home-");
  const config = normalizeConfig({
    server: { auth: "token" },
    brand: { name: "Wren" },
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } },
  });
  const registry = new Registry(config, async () => ["coder"]);
  await registry.refresh();
  const tasks = new TaskStore(registry, async () => "", null);
  const chats = new ChatService({ registry, turn: coder, home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => null });
  const auth = new Auth(dataDir);
  const app = createApp(config, registry, tasks, auth, chats);
  server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }) as Server;
  await new Promise<void>((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  token = readFileSync(join(dataDir, "owner-token"), "utf8").trim();
});

afterAll(
  () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
);

function project(): string {
  const dir = realpathSync.native(tempDir("annex-cli-code-project-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "# project\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

/** Runs `annex code` with no request in `cwd`, typing `lines` one by one. */
async function session(cwd: string, lines: (string | null)[], extra: string[] = [], typedAtQuestion: string[] = []) {
  const out: string[] = [];
  const asked: string[] = [];
  let take: ((line: string) => void) | undefined;
  const code = await run(["code", "--server", url, "--token", token, ...extra], {
    env: {},
    cwd,
    out: (t) => out.push(t),
    err: (t) => out.push(t),
    write: (t) => out.push(t),
    // A null line is the input ending (Ctrl-D), which the terminal reports as a failed question.
    typed: { next: () => undefined, listen: (fn) => ((take = fn), () => undefined) } satisfies TypedLines,
    ask: async (q) => {
      asked.push(q);
      if (q.includes("Allow?") && typedAtQuestion.length) {
        for (const line of typedAtQuestion.splice(0)) take?.(line);
        for (let i = 0; i < 200 && !out.some((l) => l.includes("before its next step")); i++) await new Promise((done) => setTimeout(done, 10));
      }
      const line = lines.length ? lines.shift()! : null;
      if (line === null) throw new Error("closed");
      return line;
    },
    turnSignal: () => new AbortController().signal,
  });
  return { code, out: out.join("\n"), asked };
}

describe("annex code with no request", () => {
  it("is the interactive session, and keeps the task options for a request", () => {
    expect(parseInvocation(["code"], {}).command).toEqual({ name: "chat", coding: true, plan: false });
    expect(parseInvocation(["code", "--continue", "--plan"], {}).command).toEqual({ name: "chat", coding: true, plan: true, resume: "latest" });
    expect(() => parseInvocation(["code", "--container"], {})).toThrow(/--container is for a code request/);
    expect(() => parseInvocation(["code", "--plan", "fix it"], {})).toThrow(/interactive session/);
    expect(parseInvocation(["code", "fix it"], {}).command).toMatchObject({ name: "code", request: "fix it" });
  });

  it("gives the agent what was typed while it worked, with the answers apart, and runs the commands afterwards", async () => {
    const dir = project();
    const r = await session(dir, ["what machine is this", "n", null], [], ["write a farewell too", "/diff"]);
    expect(r.out).toContain("it reads that before its next step");
    expect(r.out).toContain("/diff runs when it has finished");
    expect(r.out).toContain("A bye.txt");
  });

  it("works on the folder it was started in and applies the changes there on the way out", async () => {
    const dir = project();
    const r = await session(dir, ["add a greeting", "/exit", "a"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("annex code");
    expect(r.out).toContain(`repo ${dir}`);
    expect(r.out).toContain("ok   write_file greet.txt");
    expect(r.out).toContain("Changes not applied yet:");
    expect(r.asked.at(-1)).toContain(`[a]pply them to ${dir}`);
    expect(readFileSync(join(dir, "greet.txt"), "utf8")).toBe("hello\n");
    expect(r.out).toContain("annex code --resume");
  });

  it("discards the changes when told to, and leaves the folder alone", async () => {
    const dir = project();
    const r = await session(dir, ["add a greeting", "/exit", "x"]);
    expect(r.out).toContain("Discarded.");
    expect(existsSync(join(dir, "greet.txt"))).toBe(false);
  });

  it("keeps the changes on their branch when the input ends, and names the agent from brand.name on resume", async () => {
    const dir = project();
    const first = await session(dir, ["add a greeting", null]);
    expect(first.out).toMatch(/Kept on annex\//);
    expect(existsSync(join(dir, "greet.txt"))).toBe(false);
    const again = await session(dir, ["/exit", "k"], ["--continue"]);
    expect(again.out).toContain("Wren: Added greet.txt.");
    expect(again.out).not.toContain("annex: ");
  });

  it.runIf(process.platform === "darwin")("finds the chat again from a folder reached through a link (/var is /private/var)", async () => {
    const dir = project();
    const linked = dir.replace(/^\/private/, "");
    expect(linked).not.toBe(dir);
    await session(linked, ["add a greeting", null]);
    const again = await session(linked, ["/exit", "k"], ["--continue"]);
    expect(again.out).not.toContain("No earlier chat found");
  });

  it("finds the chat again from a folder reached through a link", async () => {
    const dir = project();
    const linked = join(tempDir("annex-cli-code-link-"), "linked");
    symlinkSync(dir, linked, "junction");
    const first = await session(linked, ["add a greeting", null]);
    expect(first.out).toContain(`repo ${dir}`);
    expect((await session(linked, ["/exit", "k"], ["--continue"])).out).not.toContain("No earlier chat found");
  });

  it("Ctrl-C at an approval question gives the question up and stops the turn, with no answer sent", async () => {
    const out: string[] = [];
    const lines = ["look at the machine", "/exit"];
    let turn = new AbortController();
    const code = await run(["code", "--server", url, "--token", token], {
      env: {},
      cwd: project(),
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      write: (t) => out.push(t),
      ask: (question, signal) => {
        if (!question.includes("Allow?")) return Promise.resolve(lines.shift()!);
        if (!signal) return Promise.resolve("n");
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          turn.abort();
        });
      },
      turnSignal: () => (turn = new AbortController()).signal,
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("approval needed: uname -a");
    expect(turn.signal.aborted).toBe(true);
    expect(out).toContain("(stopped)");
    expect(out.join("\n")).not.toContain("Could not send your answer");
  });

  it("--continue takes the newest chat in the folder, not just any open one", async () => {
    const dir = project();
    const idOf = (out: string) => /annex code {2}\S+ {2}mode \w+ {2}chat (\w+)/.exec(out)![1];
    const older = idOf((await session(dir, ["add a greeting", null])).out);
    await new Promise((r) => setTimeout(r, 20));
    const newer = idOf((await session(dir, ["add a greeting", null])).out);
    expect(newer).not.toBe(older);
    const again = await session(dir, ["/exit", "k"], ["--continue"]);
    expect(idOf(again.out)).toBe(newer);
  });

  it("--continue finds the chat from a folder inside the repository, and not from one beside it", async () => {
    const dir = project();
    const idOf = (out: string) => /annex code {2}\S+ {2}mode \w+ {2}chat (\w+)/.exec(out)![1];
    const first = idOf((await session(dir, ["add a greeting", null])).out);
    mkdirSync(join(dir, "src"));
    expect(idOf((await session(join(dir, "src"), ["/exit", "k"], ["--continue"])).out)).toBe(first);
    expect((await session(project(), ["/exit"], ["--continue"])).out).toContain("No earlier chat found");
  });

  it("names the branch the changes are really on after an earlier /apply", async () => {
    const dir = project();
    const r = await session(dir, ["add a greeting", "/apply", "add a farewell", "/exit", "k"]);
    const kept = /Kept on (annex\/\w+)/.exec(r.out)![1]!;
    expect(git(dir, "ls-tree", "--name-only", kept)).toContain("bye.txt");
  }, 30_000);

  it("does not apply over uncommitted changes, and keeps both", async () => {
    const dir = project();
    writeFileSync(join(dir, "README.md"), "# mine\n");
    const r = await session(dir, ["add a greeting", "/exit", "a"]);
    expect(r.out).toMatch(/uncommitted changes[\s\S]*Kept on annex\//);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# mine\n");
    expect(existsSync(join(dir, "greet.txt"))).toBe(false);
  });

  it("does not ask when nothing changed", async () => {
    const dir = project();
    const r = await session(dir, ["/exit"]);
    expect(r.out).not.toContain("Changes not applied yet");
    expect(r.asked).toEqual(["you> "]);
  });
});
