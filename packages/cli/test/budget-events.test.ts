import { describe, expect, it } from "vitest";
import { renderEvent } from "../src/render.js";

const at = "2026-12-17T10:00:00.000Z";

describe("budget events in the terminal client", () => {
  it("shows a warning and a reached limit with amounts", () => {
    expect(renderEvent({ type: "budget", at, scope: "overall", limit: "monthly", phase: "warning", used: 40.5, of: 50 })).toContain("Budget warning, the monthly budget for overall: 40.50 of 50.00 used");
    expect(renderEvent({ type: "budget", at, scope: "token phone", limit: "dailyTokens", phase: "reached", used: 1200, of: 1000 })).toContain("Budget reached, the daily token limit for token phone: 1200 of 1000 used; models it covers are stopped");
  });

  it("shows a task's own budget", () => {
    expect(renderEvent({ type: "budget", at, scope: "this task", limit: "taskSpend", phase: "reached", used: 0.5, of: 0.5 })).toContain("the spend budget for this task: 0.50 of 0.50 used");
    expect(renderEvent({ type: "budget", at, scope: "this task", limit: "taskTokens", phase: "warning", used: 900, of: 1000 })).toContain("the token budget for this task: 900 of 1000 used");
  });

  it("shows a task that moved to another model after a long wait", () => {
    expect(renderEvent({ type: "moved", at, from: "home/big", to: "cloud/mid", waitedSeconds: 1810 })).toContain("Waited 30 min for home/big, so it moved to cloud/mid");
  });

  it("shows a review or rework skipped by the budget or data policy", () => {
    const reason = "Not sent to cloud/big: the monthly budget for overall (1.00) is used up (1.20 used). The review is skipped, and the answer waits for your approval without it.";
    expect(renderEvent({ type: "skipped", at, role: "overseer", model: "cloud/big", reason })).toContain(`Overseer cloud/big skipped: ${reason}`);
    expect(renderEvent({ type: "subtask", at, subtaskId: "s1", event: { type: "skipped", at, role: "worker", model: "cloud/big", reason } })).toContain(`[s1] Worker cloud/big skipped: ${reason}`);
  });

  it("names what a job showed, and where to see it", () => {
    const preview = { id: "x".repeat(22), kind: "site", title: "Shop\nfront" };
    expect(renderEvent({ type: "preview", at, preview })).toContain("Showed a site: Shop front (on the task's page in the app)");
  });
});
