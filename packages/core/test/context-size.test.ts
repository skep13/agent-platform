import { describe, expect, it } from "vitest";
import { contextIn, knownContext, learnContext } from "../src/context-size.js";
import { profileFor, profileOf } from "../src/profiles.js";

const server = (pages: Record<string, unknown>) => {
  const asked: string[] = [];
  const get = (async (url: string | URL | Request) => {
    const path = String(url).replace("http://home.test", "");
    asked.push(path);
    return path in pages ? Response.json(pages[path]) : new Response("no", { status: 404 });
  }) as typeof fetch;
  return { asked, get };
};
const provider = (id: string) => ({ id, baseUrl: "http://home.test/v1" });

describe("how much a model holds", () => {
  it("is what it was loaded with, never what it was trained with", () => {
    expect(contextIn({ meta: { n_ctx: 32_768, n_ctx_train: 262_144 }, context_length: 262_144 })).toBe(32_768);
    expect(contextIn({ meta: { n_ctx_train: 262_144 } })).toBeUndefined();
    expect(contextIn({ max_model_len: 40_960 })).toBe(40_960);
    for (const odd of [null, "x", { context_length: "many" }, { context_length: 0 }]) expect(contextIn(odd)).toBeUndefined();
  });

  it("comes from the server, before the guess from the name and after the owner's setting", async () => {
    const p = provider("a");
    const { get, asked } = server({ "/v1/models": { data: [{ id: "qwen4" }] }, "/props?model=qwen4": { default_generation_settings: { n_ctx: 131_072 } } });
    expect(profileOf(p, "qwen4").contextTokens).toBe(profileFor("qwen4").contextTokens);
    await learnContext(p, "qwen4", get);
    expect(knownContext(p, "qwen4")).toBe(111_411);
    expect(profileOf(p, "qwen4").contextTokens).toBe(111_411);
    await learnContext(p, "qwen4", get);
    expect(asked).toEqual(["/v1/models", "/props?model=qwen4"]);
    expect(knownContext(provider("other"), "qwen4")).toBeUndefined();
  });

  it("asks nothing more when the list says it, and stays a guess when the server doesn't say", async () => {
    const listed = server({ "/v1/models": { data: [{ id: "m", context_length: 65_536 }] } });
    await learnContext(provider("b"), "m", listed.get);
    expect(listed.asked).toEqual(["/v1/models"]);
    const silent = server({ "/v1/models": { data: [{ id: "m" }] } });
    await learnContext(provider("c"), "m", silent.get);
    expect(knownContext(provider("c"), "m")).toBeUndefined();
    await learnContext(provider("d"), "m", (async () => Promise.reject(new Error("off"))) as typeof fetch);
    expect(knownContext(provider("d"), "m")).toBeUndefined();
  });
});
