import { describe, expect, it } from "vitest";
import { isWorkGoingOn, type Working } from "../src/at-work.js";

const QUIET: Working = {
  tasks: { list: () => [{ status: "done" }, { status: "awaiting_approval" }] },
  chats: { list: () => [{ status: "idle" }] },
  runs: { list: () => [{ status: "finished" }] },
  evals: { isRunning: false },
  pairing: { isWaiting: false },
};

describe("whether a new version may start now", () => {
  it("may when everything has come to rest, also without a folder for chats", () => {
    expect(isWorkGoingOn(QUIET)).toBe(false);
    expect(isWorkGoingOn({ ...QUIET, chats: undefined })).toBe(false);
  });

  it("may while a job waits that has not begun, because it goes on after the restart", () => {
    expect(isWorkGoingOn({ ...QUIET, tasks: { list: () => [{ status: "queued" }] } })).toBe(false);
  });

  it.each<[string, Partial<Working>]>([
    ["a job that has begun and waits for its next turn", { tasks: { list: () => [{ status: "queued", started: { at: "2026-12-24T12:00:00Z", model: "m" } }] } }],
    ["a running job", { tasks: { list: () => [{ status: "running" }] } }],
    ["a chat that answers", { chats: { list: () => [{ status: "running" }] } }],
    ["a chat that waits for a yes", { chats: { list: () => [{ status: "waiting" }] } }],
    ["a training run", { runs: { list: () => [{ status: "running" }] } }],
    ["a check of the models", { evals: { isRunning: true } }],
    ["a phone that is being paired", { pairing: { isWaiting: true } }],
  ])("may not during %s", (_, busy) => {
    expect(isWorkGoingOn({ ...QUIET, ...busy })).toBe(true);
  });
});
