import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { groupModels, ModelGroups, shortName } from "../src/model-groups";

const of = (...ids: string[]) => ids.map((id) => ({ id }));

describe("the groups of models", () => {
  it("puts ChatGPT, Claude and your own servers first, each in a useful order", () => {
    const groups = groupModels(of("lab/qwen4", "openrouter/x/y", "claude/haiku", "claude/opus", "chatgpt/gpt-6-sol", "chatgpt/gpt-6.3-astra", "home/llama"));
    expect(groups.map((g) => [g.name, g.models.map((m) => m.id)])).toEqual([
      ["ChatGPT", ["chatgpt/gpt-6.3-astra", "chatgpt/gpt-6-sol"]],
      ["Claude", ["claude/opus", "claude/haiku"]],
      ["Local", ["lab/qwen4", "home/llama"]],
      ["OpenRouter", ["openrouter/x/y"]],
    ]);
    expect(["claude/opus", "chatgpt/gpt-6-sol", "openrouter/x/y", "lab/qwen4"].map(shortName)).toEqual(["Opus", "gpt-6-sol", "x/y", "lab/qwen4"]);
  });

  it("starts closed and says which model is chosen, and is a plain list when there is one group", () => {
    const draw = (ids: string[]) => renderToStaticMarkup(createElement(ModelGroups, { models: of(...ids), current: "claude/opus", hint: () => undefined, pick: () => undefined }));
    expect(draw(["claude/opus", "claude/haiku", "lab/qwen4"])).toContain("<b>Claude</b><small>Opus</small>");
    expect(draw(["claude/opus", "claude/haiku", "lab/qwen4"])).not.toContain("Haiku");
    expect(draw(["claude/opus", "claude/haiku"])).toContain("Haiku");
  });

  it("names exact versions, and folds older ones away unless one is chosen", () => {
    const models = [{ id: "claude/claude-opus-4", title: "Opus 4", isOlder: true }, { id: "claude/opus", title: "Opus 5" }];
    const draw = (current: string) => renderToStaticMarkup(createElement(ModelGroups, { models, current, hint: () => undefined, pick: () => undefined }));
    expect(draw("claude/opus")).toMatch(/Opus 5.*Older versions/);
    expect(draw("claude/opus")).not.toContain("Opus 4");
    expect(draw("claude/claude-opus-4")).toMatch(/Opus 5.*Opus 4/);
  });
});
