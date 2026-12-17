import { describe, expect, it } from "vitest";
import { renderEvent } from "../src/render.js";

const at = "2026-12-16T10:00:00.000Z";
const usage = { enabled: true, available: true, hour: 1, day: 3, runsPerHour: 4, runsPerDay: 20, maxRunTimeMs: 1_200_000, resetsAt: null, reason: null };
const event = { type: "subscription" as const, at, model: "subscription/codex-cli", routeLabel: "ChatGPT subscription via Codex CLI", usage };

describe("subscription workers in the terminal client", () => {
  it("shows the route, where it ran and the usage when a run starts and finishes", () => {
    expect(renderEvent({ ...event, phase: "started", isolation: "jail" })).toContain("subscription/codex-cli (ChatGPT subscription via Codex CLI) started in the jail: 1 of 4 runs this hour, 3 of 20 today");
    expect(renderEvent({ ...event, phase: "finished" })).toContain("subscription/codex-cli (ChatGPT subscription via Codex CLI) finished: 1 of 4 runs this hour, 3 of 20 today");
  });

  it("says why a route was refused or failed", () => {
    expect(renderEvent({ ...event, phase: "refused", reason: "Subscription hourly run limit reached" })).toContain("subscription/codex-cli (ChatGPT subscription via Codex CLI) refused: Subscription hourly run limit reached");
    expect(renderEvent({ ...event, phase: "failed", reason: "Subscription worker exceeded its time limit" })).toContain("subscription/codex-cli (ChatGPT subscription via Codex CLI) failed: Subscription worker exceeded its time limit");
  });
});
