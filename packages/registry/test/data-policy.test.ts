import { describe, expect, it } from "vitest";
import { DATA_LEVELS, dataView, jobDataLevel, mayReceive, providerRefusal, readDataLevel, readProviderRule, strictestLevel, stricterOf } from "../src/index.js";

describe("data levels", () => {
  it("lets a model take only jobs that are no stricter than it", () => {
    const allowed = DATA_LEVELS.flatMap((model) => DATA_LEVELS.filter((job) => mayReceive(model, job)).map((job) => `${job} on ${model}`));
    expect(allowed).toEqual(["local-only on local-only", "no-training on local-only", "allow on local-only", "no-training on no-training", "allow on no-training", "allow on allow"]);
  });

  it("lets only the owner loosen a job below the install's level", () => {
    expect(jobDataLevel("no-training", "allow", false)).toBe("no-training");
    expect(jobDataLevel("no-training", "local-only", false)).toBe("local-only");
    expect(jobDataLevel("no-training", "allow", true)).toBe("allow");
    expect(jobDataLevel("no-training", undefined, true)).toBe("no-training");
  });

  it("takes the stricter of levels, and none when one is unreadable", () => {
    expect(stricterOf("allow", "local-only")).toBe("local-only");
    expect(strictestLevel(["allow", "no-training"])).toBe("no-training");
    expect(strictestLevel(["allow", "anything"])).toBeNull();
    expect(strictestLevel([])).toBeNull();
    expect(() => readDataLevel("public", "data")).toThrow('data must be "local-only", "no-training", "allow"');
  });
});

describe("provider rules", () => {
  const model = { id: "cloud/large", provider: "cloud" };

  it("refuse a forbidden provider even when it is also allowed, and any that is not on the allow list", () => {
    expect(providerRefusal({ allow: ["cloud"], forbid: ["cloud"] }, model)).toContain("forbidden");
    expect(providerRefusal({ allow: ["home"] }, model)).toContain("only use home");
    expect(providerRefusal({ allow: ["cloud"] }, model)).toBeNull();
    expect(providerRefusal(undefined, model)).toBeNull();
  });

  it("refuse a rule that names nobody or a provider that does not exist", () => {
    for (const raw of [{}, { allow: [] }, { permit: ["home"] }, []]) expect(() => readProviderRule(raw, "providers"), JSON.stringify(raw)).toThrow();
    expect(() => readProviderRule({ allow: ["clod"] }, "providers", (id) => id === "cloud")).toThrow('no provider called "clod"');
  });

  it("hide what was stored under a stricter level or rule", () => {
    const view = dataView("no-training", "allow", { allow: ["home"] });
    expect(view.sees("no-training", { allow: ["home", "cloud"] })).toBe(true);
    expect(view.sees("local-only")).toBe(false);
    expect(view.sees("allow", { allow: ["home"] })).toBe(true);
    expect(view.sees("no-training", { forbid: ["home"] })).toBe(false);
  });
});
