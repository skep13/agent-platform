import { describe, expect, it } from "vitest";
import { Registry, type Model, type RegistrySettings, type Role } from "../src/index.js";

const CLI: Model = { id: "subscription/cli", provider: "subscription", name: "cli", roles: ["worker"], skills: ["code"], score: 1, scores: {}, online: true, data: "allow" };

const settings = (over: Partial<RegistrySettings> = {}): RegistrySettings => ({
  providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }, { id: "cloud", baseUrl: "http://cloud.test/v1" }],
  models: { "home/coder": { skills: ["code"], score: 0.6 }, "cloud/large": { score: 0.8, scores: { code: 0.5 } } },
  slots: {},
  ...over,
});

const listModels = async ({ id }: { id: string }) => (id === "home" ? ["coder"] : ["large"]);

async function registryOf(over?: Partial<RegistrySettings>, subscriptionModels?: () => Model[]): Promise<Registry> {
  const registry = new Registry(settings(over), { listModels, ...(subscriptionModels ? { subscriptionModels } : {}) });
  await registry.refresh();
  return registry;
}

describe("picking a model", () => {
  it("takes the best score for the skill, and the next when that one is excluded", async () => {
    const registry = await registryOf();
    expect(registry.pick("worker", "code")?.id).toBe("home/coder");
    expect(registry.pick("worker", "answer")?.id).toBe("cloud/large");
    expect(registry.pick("worker", "code", ["home/coder"])?.id).toBe("cloud/large");
    expect(registry.pick("worker", "code", ["home/coder", "cloud/large"])).toBeUndefined();
    expect(registry.pick("router")).toBeUndefined();
  });

  it("never gives a pinned model that is excluded", async () => {
    const registry = await registryOf({ slots: { worker: "cloud/large" } });
    expect(registry.pick("worker", "code")?.id).toBe("cloud/large");
    expect(registry.pick("worker", "code", ["cloud/large"])?.id).toBe("home/coder");
  });

  it("keeps subscription models to coding tasks, whatever their score or pin", async () => {
    for (const slots of [{}, { worker: CLI.id }]) {
      const registry = await registryOf({ slots }, () => [CLI]);
      for (const role of ["router", "worker", "overseer"] as Role[]) expect(registry.pick(role, "code")?.provider).not.toBe("subscription");
      expect(registry.pickTaskWorker("code", false)?.id).not.toBe(CLI.id);
      expect(registry.pickTaskWorker("answer", true)?.id).not.toBe(CLI.id);
      expect(registry.pickTaskWorker("code", true)?.id).toBe(CLI.id);
    }
  });

  it("uses measured scores only where the owner set none", async () => {
    const measured = new Map([["home/coder", { code: 0.1 }], ["cloud/large", { research: 1 }], ["home/plain", { code: 0.9 }]]);
    const registry = new Registry(settings({ models: { "home/coder": { score: 0.6 } } }), { listModels: async ({ id }) => (id === "home" ? ["coder", "plain"] : []), evalScores: () => measured });
    await registry.refresh();
    const scores = Object.fromEntries(registry.list().map((model) => [model.id, model.scores.code]));
    expect(scores).toEqual({ "home/coder": undefined, "home/plain": 0.9 });
    expect(registry.pick("worker", "code")?.id).toBe("home/coder");
  });
});

describe("the list", () => {
  it("counts a model nobody marked as allow, the level only the least strict jobs may use", async () => {
    const levels = Object.fromEntries((await registryOf()).list().map((model) => [model.id, model.data]));
    expect(levels).toEqual({ "home/coder": "local-only", "cloud/large": "allow" });
  });

  it("marks a provider that fails offline, says why, and keeps the others", async () => {
    let isUp = true;
    const registry = new Registry(settings(), {
      listModels: async (provider) => {
        if (provider.id === "home" && !isUp) throw new Error("connection refused");
        return listModels(provider);
      },
    });
    await registry.refresh();
    isUp = false;
    await registry.refresh();
    expect(registry.providers().map(({ id, online, error }) => ({ id, online, error }))).toEqual([{ id: "home", online: false, error: "connection refused" }, { id: "cloud", online: true, error: undefined }]);
    expect(registry.pick("worker", "code")?.id).toBe("cloud/large");
  });
});
