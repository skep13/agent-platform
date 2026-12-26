import { describe, expect, it } from "vitest";
import { consentTo } from "../src/cloud-consent.js";
import { compactMessages } from "../src/context.js";
import { normalizeConfig } from "../src/config.js";
import type { DataLevel } from "../src/data-policy.js";
import { Guard, type Job } from "../src/guard.js";
import type { AgentMessage, ChatMessage } from "../src/llm.js";
import { OTHER_WORK_LEFT_OUT } from "../src/outgoing.js";
import { runAgent } from "../src/agent.js";
import { ToolsUnsupportedError } from "../src/llm.js";
import { Registry } from "../src/registry.js";

const LEVEL_OF: Record<string, DataLevel> = { home: "local-only", private: "no-training", cloud: "allow" };

async function guarded() {
  const config = normalizeConfig({ providers: Object.entries(LEVEL_OF).map(([id, data]) => ({ id, baseUrl: `http://${id}.test/v1`, data })) });
  const registry = new Registry(config, async () => ["m"]);
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  return { guard, providerOf: (id: string) => config.providers.find((p) => p.id === id)! };
}

const OPEN_JOB: Job = { data: "allow", by: "owner", ref: "t" };

describe("what is put on a message for the model that is really used", () => {
  it.each<[DataLevel, string[]]>([["local-only", ["home"]], ["no-training", ["home", "private"]], ["allow", ["home", "private", "cloud"]]])("sends notes gathered at %s only to %s", async (level, receivers) => {
    const { guard, providerOf } = await guarded();
    const messages: ChatMessage[] = [{ role: "system", content: "be brief", notes: { text: "the door code is 4711", level } }, { role: "user", content: "hi" }];
    const sent: Record<string, AgentMessage[]> = {};
    for (const id of Object.keys(LEVEL_OF)) {
      const request = { provider: providerOf(id), model: "m", messages };
      await guard.turnFn(async (req) => ((sent[id] = req.messages), { content: "ok", toolCalls: [] }), OPEN_JOB)(request);
      await guard.chatFn(async (req) => (expect(req.messages).toEqual(sent[id]), "ok"), OPEN_JOB)(request);
    }
    for (const id of Object.keys(LEVEL_OF)) {
      expect(sent[id]![0]).toEqual({ role: "system", content: receivers.includes(id) ? "be brief\n\nthe door code is 4711" : "be brief" });
    }
  });

  describe("results that came from the owner's other work", () => {
    const FOUND = "the door code is 4711";
    const callTo = (name: string): AgentMessage[] => [{ role: "assistant", content: null, toolCalls: [{ id: "1", name, arguments: "{}" }] }, { role: "tool", toolCallId: "1", content: FOUND }];
    const asText = (name: string): AgentMessage[] => [{ role: "assistant", content: `{"tool":"${name}"}` }, { role: "user", content: `Result of ${name} (ok):\n${FOUND}` }];
    const conversations = (names: string[]) => names.flatMap((name) => [callTo(name), asText(name)]);
    const LOOKS_ELSEWHERE = ["search_chats", "list_jobs", "forget", "remember"];

    it("stay with models of the job's own level", async () => {
      const { guard, providerOf } = await guarded();
      const consent = consentTo({ id: "cloud/m", provider: "cloud", data: "allow" }, "chat");
      const received = async (id: string, messages: AgentMessage[]) => {
        let text = "";
        await guard.turnFn(async (req) => ((text = JSON.stringify(req.messages)), { content: "ok", toolCalls: [] }), { ...OPEN_JOB, data: "local-only", cloudModel: consent })({ provider: providerOf(id), model: "m", messages });
        return text;
      };
      for (const messages of conversations(LOOKS_ELSEWHERE)) {
        expect(await received("home", messages)).toContain(FOUND);
        expect(await received("cloud", messages)).not.toContain(FOUND);
        expect(await received("cloud", messages)).toContain(OTHER_WORK_LEFT_OUT);
      }
      for (const messages of conversations(["read_file"])) expect(await received("cloud", messages)).toContain(FOUND);
    });

    it("are not retold in the summary of a long chat", async () => {
      const told: string[] = [];
      const later: AgentMessage[] = Array.from({ length: 4 }, (_, i) => ({ role: "user", content: `message ${i}` }));
      for (const messages of conversations(LOOKS_ELSEWHERE)) await compactMessages([{ role: "system", content: "" }, ...messages, ...later], async (text) => (told.push(text), "short"), 2);
      expect(told).toHaveLength(2 * LOOKS_ELSEWHERE.length);
      expect(told.join()).toContain(OTHER_WORK_LEFT_OUT);
      expect(told.join()).not.toContain(FOUND);
    });
  });

  it("looks at the job again at every send", async () => {
    const { guard, providerOf } = await guarded();
    let level: DataLevel = "allow";
    const turn = guard.turnFn(async () => ({ content: "ok", toolCalls: [] }), () => ({ ...OPEN_JOB, data: level }));
    const request = { provider: providerOf("cloud"), model: "m", messages: [{ role: "user", content: "hi" }] as ChatMessage[] };
    await turn(request);
    level = "local-only";
    await expect(turn(request)).rejects.toThrow(/data policy is local-only/);
  });

  it("keeps the notes when the agent falls back to JSON actions", async () => {
    const { guard, providerOf } = await guarded();
    const seen: string[] = [];
    const turn = guard.turnFn(async (req) => {
      if (req.tools) throw new ToolsUnsupportedError("no tools");
      seen.push(String(req.messages[0]!.content));
      return { content: '{"done":"ok"}', toolCalls: [] };
    }, OPEN_JOB);
    await runAgent({ provider: providerOf("home"), model: "m", turn, task: "hi", root: ".", notes: { text: "the door code is 4711", level: "local-only" } });
    expect(seen[0]).toContain("reply");
    expect(seen[0]).toContain("4711");
  });
});
