import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { Turn, TurnFn } from "../src/llm.js";
import { PreviewStore } from "../src/previews.js";
import { Registry } from "../src/registry.js";
import type { Tool } from "../src/tools.js";

vi.mock("../src/tools-extra.js", async (original) => {
  const real = await original<typeof import("../src/tools-extra.js")>();
  const read = async (args: Record<string, unknown>) => (String(args.url).includes("missing") ? { ok: false, output: "The server answered 404." } : { ok: true, output: "Heat pumps work." });
  return { ...real, defaultTools: (): Tool[] => real.defaultTools().map((tool) => (tool.spec.name === "web_fetch" ? { ...tool, run: read } : tool)) };
});

const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const report = (title: string) => [
  call("write_file", { path: "heat.md", content: "# Heat\n\nThey work [1].\n" }),
  call("show_preview", { kind: "report", title, path: "heat.md", sources: [{ url: "https://pages.example/read" }, { url: "https://pages.example/missing" }, { url: "https://pages.example/never" }] }),
  { content: "Done.", toolCalls: [] },
];

it("remembers the pages a chat really read, also after the core restarts, and marks a report's sources by them", async () => {
  const home = mkdtempSync(join(tmpdir(), "annex-previews-fetched-"));
  const workspace = mkdtempSync(join(tmpdir(), "annex-previews-fetched-repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: workspace });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "start");
  const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], score: 0.9 } } });
  const registry = new Registry(cfg, async () => ["coder"]);
  await registry.refresh();
  const service = (script: Turn[]) => {
    const turn: TurnFn = async () => script.shift()!;
    return new ChatService({ registry, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => workspace, previews: new PreviewStore(join(home, "previews")) });
  };
  const readOf = async (chats: ChatService, id: string) => (await chats.get(id)).previews.at(-1)!.sources!.map((source) => [new URL(source.url).pathname, source.read]);
  const expected = [["/read", true], ["/missing", false], ["/never", false]];

  const first = service([call("web_fetch", { url: "https://pages.example/read#part" }), call("web_fetch", { url: "https://pages.example/missing" }), ...report("first")]);
  const { id } = await first.create({});
  await first.ask(id, "write about heat pumps");
  expect(await readOf(first, id)).toEqual(expected);

  const restarted = service(report("second"));
  await restarted.ask(id, "write it again");
  const { previews } = await restarted.get(id);
  expect(previews.map((p) => p.title)).toEqual(["first", "second"]);
  expect(await readOf(restarted, id)).toEqual(expected);
});
