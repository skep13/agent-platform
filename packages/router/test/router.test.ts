import { describe, expect, it } from "vitest";
import { Registry, type ChatRequest } from "@agent-platform/registry";
import { keywordRoute, parseRoute, route } from "../src/index.js";

async function registryWith(models: string[]): Promise<Registry> {
  const registry = new Registry(
    { providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: Object.fromEntries(models.map((name) => [`home/${name}`, { roles: ["router" as const] }])), slots: {} },
    { listModels: async () => models },
  );
  await registry.refresh();
  return registry;
}

describe("route", () => {
  it("asks the router model with the prompt framed as data", async () => {
    const asked: ChatRequest[] = [];
    const routed = await route("Why is the sky blue?", await registryWith(["small"]), async (request) => {
      asked.push(request);
      return '{"skill": "answer", "reason": "a question"}';
    });
    expect(routed).toEqual({ skill: "answer", reason: "a question", by: "home/small" });
    expect(asked[0]).toMatchObject({ model: "small", provider: { id: "home" }, json: true });
    expect(asked[0]!.messages.at(-1)!.content).toBe('Request to route:\n"""\nWhy is the sky blue?\n"""');
  });

  it("sends nothing when every router model is excluded, or there is none", async () => {
    const chat = async () => {
      throw new Error("must not be asked");
    };
    expect(await route("Fix the bug", await registryWith(["small"]), chat, undefined, ["home/small"])).toEqual({ skill: "code", reason: 'matched "bug"', by: null });
    expect((await route("Fix the bug", await registryWith([]), chat)).by).toBeNull();
  });

  it("falls back to keywords when the model fails or answers with something else", async () => {
    const registry = await registryWith(["small"]);
    const failed = await route("Compare two papers", registry, async () => {
      throw new Error("busy");
    });
    expect(failed).toEqual({ skill: "research", reason: "router failed (busy); used keywords", by: null });
    expect(await route("Hello", registry, async () => "I would say answer")).toEqual({ skill: "answer", reason: "router reply unreadable; used keywords", by: null });
  });
});

describe("its two halves", () => {
  it("reads JSON inside other text and refuses an unknown skill", () => {
    expect(parseRoute('Sure: {"skill": "OPS", "reason": "server"}')).toEqual({ skill: "ops", reason: "server" });
    expect(parseRoute('{"skill": "sing"}')).toBeNull();
    expect(parseRoute("{broken}")).toBeNull();
  });

  it("matches keywords, and answers when nothing matches", () => {
    expect(keywordRoute("restart the server").skill).toBe("ops");
    expect(keywordRoute("hello there")).toEqual({ skill: "answer", reason: "no keywords matched", by: null });
  });
});
