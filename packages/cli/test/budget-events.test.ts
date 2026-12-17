import { describe, expect, it } from "vitest";
import { renderEvent } from "../src/render.js";

const at = "2026-12-17T10:00:00.000Z";

describe("budget events in the terminal client", () => {
  it("shows a warning and a reached limit with amounts", () => {
    expect(renderEvent({ type: "budget", at, scope: "overall", limit: "monthly", phase: "warning", used: 40.5, of: 50 })).toContain("Budget warning, the monthly budget for overall: 40.50 of 50.00 used");
    expect(renderEvent({ type: "budget", at, scope: "token phone", limit: "dailyTokens", phase: "reached", used: 1200, of: 1000 })).toContain("Budget reached, the daily token limit for token phone: 1200 of 1000 used; models it covers are stopped");
  });

  it("shows a review or rework skipped by the budget or data policy", () => {
    const reason = "Not sent to cloud/big: the monthly budget for overall (1.00) is used up (1.20 used). The review is skipped, and the answer waits for your approval without it.";
    expect(renderEvent({ type: "skipped", at, role: "overseer", model: "cloud/big", reason })).toContain(`Overseer cloud/big skipped: ${reason}`);
    expect(renderEvent({ type: "subtask", at, subtaskId: "s1", event: { type: "skipped", at, role: "worker", model: "cloud/big", reason } })).toContain(`[s1] Worker cloud/big skipped: ${reason}`);
  });
});
