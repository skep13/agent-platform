import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.js";
import { consentTo } from "../src/cloud-consent.js";
import { normalizeConfig } from "../src/config.js";
import { Guard, type Job } from "../src/guard.js";
import type { AgentMessage, ChatFn, TurnFn, TurnRequest } from "../src/llm.js";
import { HIDDEN_SECRET, maskSecrets } from "../src/mask.js";
import { Registry } from "../src/registry.js";

const fake = (prefix: string, length: number) => prefix + "a1B2c3D4e5".repeat(20).slice(0, length);
const PEM = (kind: string) => `-----BEGIN ${kind}PRIVATE KEY-----\n${fake("MII", 60)}\n${fake("", 64)}\n-----END ${kind}PRIVATE KEY-----`;

describe("finding secrets in text", () => {
  it("leaves real source files as they are", () => {
    const here = fileURLToPath(new URL("../src/", import.meta.url));
    const files = readdirSync(here).filter((name) => name.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(50);
    const numbered = (text: string) => text.split("\n").map((line, i) => `${i + 1}\t${line}`).join("\n");
    const changed = files.filter((name) => {
      const text = readFileSync(join(here, name), "utf8");
      return [text, numbered(text), JSON.stringify(text)].some((form) => maskSecrets(form) !== form);
    });
    expect(changed).toEqual([]);
  });
});

const SECRET = fake("ghp_", 36);

async function guarded() {
  const config = normalizeConfig({
    providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }, { id: "private", baseUrl: "http://private.test/v1", data: "no-training" }, { id: "cloud", baseUrl: "http://cloud.test/v1" }],
  });
  const registry = new Registry(config, async () => ["m"]);
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  const job: Job = { data: "allow", by: "owner", ref: "t" };
  const providerOf = (id: string) => config.providers.find((p) => p.id === id)!;
  return { guard, job, providerOf };
}

describe("what a cloud model is sent", () => {
  const history: AgentMessage[] = [
    { role: "system", content: `note ${SECRET}` },
    { role: "user", content: `file: ${SECRET}` },
    { role: "assistant", content: null, toolCalls: [{ id: "1", name: "write_file", arguments: JSON.stringify({ path: "a", content: `x\n${PEM("")}` }) }] },
    { role: "tool", toolCallId: "1", content: `read ${SECRET}` },
  ];

  it("has no secret in any message or tool call, and a local model gets it all", async () => {
    const { guard, job, providerOf } = await guarded();
    const sent: TurnRequest[] = [];
    const turn = guard.turnFn(async (req) => (sent.push(req), { content: "ok", toolCalls: [] }), job);
    for (const id of ["cloud", "private"]) {
      await turn({ provider: providerOf(id), model: "m", messages: history });
      const text = JSON.stringify(sent.at(-1)!.messages);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("PRIVATE KEY");
      const call = sent.at(-1)!.messages[2] as { toolCalls: { arguments: string }[] };
      expect(JSON.parse(call.toolCalls[0]!.arguments)).toEqual({ path: "a", content: `x\n${HIDDEN_SECRET}` });
    }
    await turn({ provider: providerOf("home"), model: "m", messages: history });
    expect(sent.at(-1)!.messages).toEqual(history);
    expect(JSON.stringify(history)).toContain(SECRET);
  });

  it("is masked for plain chat calls too, also when the owner said yes to that model for a local-only job", async () => {
    const { guard, job, providerOf } = await guarded();
    const sent: string[] = [];
    const chat: ChatFn = async (req) => (sent.push(JSON.stringify(req.messages)), "ok");
    await guard.chatFn(chat, { ...job, data: "local-only", cloudModel: consentTo({ id: "cloud/m", provider: "cloud", data: "allow" }, "task") })({ provider: providerOf("cloud"), model: "m", messages: [{ role: "user", content: SECRET }] });
    expect(sent[0]).toBe(JSON.stringify([{ role: "user", content: HIDDEN_SECRET }]));
  });

  it("cannot come back as a file with the secret overwritten", async () => {
    const { guard, job, providerOf } = await guarded();
    const root = mkdtempSync(join(tmpdir(), "annex-mask-"));
    const before = `TOKEN=${SECRET}\nPORT=1\n`;
    writeFileSync(join(root, ".settings"), before);
    const steps: { name: string; args: unknown }[] = [
      { name: "read_file", args: { path: ".settings" } },
      { name: "write_file", args: { path: ".settings", content: `TOKEN=${HIDDEN_SECRET}\nPORT=2\n` } },
      { name: "edit_file", args: { path: ".settings", old_text: "PORT=1", new_text: "PORT=2" } },
    ];
    const seen: string[] = [];
    const turn: TurnFn = async (req) => {
      seen.push(JSON.stringify(req.messages));
      const step = steps.shift();
      return step ? { content: "", toolCalls: [{ id: String(steps.length), name: step.name, arguments: JSON.stringify(step.args) }] } : { content: "done", toolCalls: [] };
    };
    const outputs: boolean[] = [];
    await runAgent({ provider: providerOf("cloud"), model: "m", turn: guard.turnFn(turn, job), task: "set the port to 2", root, onStep: (s) => outputs.push(s.ok) });
    expect(outputs.slice(0, 3)).toEqual([true, false, true]);
    expect(readFileSync(join(root, ".settings"), "utf8")).toBe(before.replace("PORT=1", "PORT=2"));
    expect(seen.join()).not.toContain(SECRET);
    expect(seen[2]).toContain("edit_file on the lines around it");
  });
});
