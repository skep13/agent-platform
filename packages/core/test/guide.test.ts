import { describe, expect, it } from "vitest";
import { findAnswers, parseGuide } from "../src/guide.js";
import { GUIDE } from "../src/guide-text.js";
import { Hono } from "hono";
import { guideRoutes, guideTool } from "../src/guide-tool.js";
import type { Env } from "../src/server.js";
import { READ_ONLY } from "../src/tools-extra.js";
import type { ToolContext } from "../src/tools.js";

const entries = parseGuide(GUIDE);
const best = (q: string) => findAnswers(entries, q)[0]?.id;

describe("the guide", () => {
  it("is about Oriel in the app, and the agent can still look up Annex", async () => {
    const app = new Hono<Env>();
    guideRoutes()(app);
    const { entries: shown } = (await (await app.request("/api/guide")).json()) as { entries: { id: string; title: string }[] };
    expect(shown.length).toBeGreaterThan(10);
    expect(shown.map((e) => e.title).join(" ")).not.toContain("Annex");
    expect((await guideTool().run({ question: "link oriel to annex" }, {} as ToolContext)).output).toContain("annex network link");
  });

  it("has a topic, a title and an answer for every entry, and no two share an address", () => {
    expect(entries.length).toBeGreaterThan(20);
    for (const e of entries) expect([e.id, e.topic, e.title, e.body].every(Boolean), e.title).toBe(true);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it.each([
    ["how do i add my ollama model", "how-do-i-connect-my-model"],
    ["my model is offline", "my-model-won-t-connect"],
    ["model keeps disconnecting error", "my-model-won-t-connect"],
    ["I forgot my password", "i-can-t-sign-in"],
    ["how do i delete my account", "how-do-i-see-or-delete-my-data"],
    ["can you order pizza through annex", "what-can-t-annex-do"],
    ["is it free", "what-do-i-need-before-i-start"],
    ["install oriel on my mac", "how-do-i-install-oriel"],
    ["link oriel and annex", "how-do-i-link-oriel-to-annex"],
    ["why is my project stuck in the queue", "why-is-my-project-waiting"],
    ["can other people see my project", "who-can-see-my-project"],
    ["make a tool for the shop", "how-do-i-publish-a-tool"],
    ["where do i download the finished files", "how-do-i-get-the-result"],
    ["stop asking for permission", "why-does-oriel-keep-asking-me"],
    ["use it from telegram", "can-i-message-oriel-from-telegram-or-discord"],
    ["type to it from my phone", "how-do-i-use-oriel-from-my-phone"],
    ["undo a change oriel made", "how-do-i-let-oriel-work-on-my-files"],
    ["how do I use the virtual machine", "what-are-the-sandbox-and-the-desktop"],
  ])("answers %j", (question, id) => expect(findAnswers(entries, question).slice(0, 2).map((e) => e.id)).toContain(id));

  it("says nothing rather than guess", () => {
    for (const q of ["best pizza in naples", "", "what is it"]) expect(best(q)).toBeUndefined();
  });

  it("reaches the model as a tool that also works in plan mode", async () => {
    const tool = guideTool();
    expect(READ_ONLY.has(tool.spec.name)).toBe(true);
    const ctx = {} as ToolContext;
    expect((await tool.run({ question: "connect my model" }, ctx)).output).toContain("connector.py");
    expect((await tool.run({ question: "weather" }, ctx)).output).toContain("doesn't cover that");
  });
});
