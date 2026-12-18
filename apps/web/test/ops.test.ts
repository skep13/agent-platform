import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type { AlertEntry, RunSummary } from "../src/api";
import { canFix, canStop, compareQuery, formatValue, latestLine, ownerOnlyNotice, ruleHits, toggleCompare, watcherAlerts } from "../src/ops-lib";

function run(over: Partial<RunSummary> = {}): RunSummary {
  return { id: "r1", name: "train", status: "running", command: ["python", "train.py"], createdAt: "2026-12-18T00:00:00Z", params: {}, rules: { nan: true }, actions: [], fired: [], notes: [], latest: {}, ...over };
}

const alert = (source: string, text: string, at: string): AlertEntry => ({ at, source, text, sent: ["discord"], failed: [] });

describe("run lines", () => {
  it("shows numbers briefly and non-finite values by name", () => {
    expect(formatValue(0.123456789)).toBe("0.1235");
    expect(formatValue(12)).toBe("12");
    expect(formatValue("NaN")).toBe("NaN");
    expect(formatValue("-Infinity")).toBe("-Infinity");
    expect(formatValue(null)).toBe("none");
  });

  it("lists the first latest metrics and counts the rest", () => {
    expect(latestLine({})).toBe("no metrics yet");
    expect(latestLine({ loss: 0.5, acc: 0.9 })).toBe("loss 0.5, acc 0.9");
    expect(latestLine({ a: 1, b: 2, c: 3, d: 4, e: 5 })).toBe("a 1, b 2, c 3, d 4 and 1 more");
  });

  it("names the rules that fired", () => {
    expect(ruleHits(run())).toEqual([]);
    expect(ruleHits(run({ fired: ["nan", "stall", "above", "below"] }))).toEqual(["NaN or infinite value", "no improvement", "above its limit", "below its limit"]);
    expect(ruleHits(run({ fired: ["other"] }))).toEqual(["other"]);
  });
});

describe("stopping", () => {
  it("offers stop only for a running run Annex started", () => {
    expect(canStop(run())).toBe(true);
    expect(canStop(run({ status: "finished" }))).toBe(false);
    expect(canStop(run({ command: undefined, tracker: { kind: "mlflow", ref: "abc" } }))).toBe(false);
  });
});

describe("asking for a fix", () => {
  it("offers a fix only for a run that allows the fix action", () => {
    expect(canFix(run())).toBe(false);
    expect(canFix(run({ actions: ["stop"] }))).toBe(false);
    expect(canFix(run({ actions: ["stop", "fix"] }))).toBe(true);
    expect(canFix(run({ actions: ["fix"], status: "finished" }))).toBe(true);
  });
});

describe("comparing", () => {
  it("keeps the two newest picks and lets a pick be undone", () => {
    expect(toggleCompare([], "a")).toEqual(["a"]);
    expect(toggleCompare(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleCompare(["a", "b"], "c")).toEqual(["b", "c"]);
    expect(toggleCompare(["a", "b"], "a")).toEqual(["b"]);
  });

  it("builds the compare address from plain ids", () => {
    expect(compareQuery(["a1", "b2"])).toBe("/api/runs/compare?ids=a1,b2");
    expect(compareQuery(["a/b", "c d"])).toBe("/api/runs/compare?ids=a%2Fb,c%20d");
  });
});

describe("watchers", () => {
  const alerts = [
    alert("Watcher ci", "build failed", "2026-12-18T01:00:00Z"),
    alert("Watcher ci", "back to normal. All green", "2026-12-18T02:00:00Z"),
    alert("Watcher ci", "build failed again", "2026-12-18T03:00:00Z"),
    alert("Watcher models", "server down", "2026-12-18T04:00:00Z"),
    alert("Run train", "failed", "2026-12-18T05:00:00Z"),
  ];

  it("finds the last alert and the last recovery of one watcher", () => {
    const found = watcherAlerts(alerts, "ci");
    expect(found.lastAlert?.text).toBe("build failed again");
    expect(found.lastRecovery?.text).toBe("back to normal. All green");
  });

  it("does not mix up watchers or runs", () => {
    expect(watcherAlerts(alerts, "models").lastRecovery).toBeUndefined();
    expect(watcherAlerts(alerts, "queue")).toEqual({});
    expect(watcherAlerts(alerts, "train")).toEqual({});
  });
});

describe("named tokens", () => {
  it("turns the owner-only answer into a plain notice", () => {
    expect(ownerOnlyNotice("only the owner token can use runs, watchers and alerts")).toMatch(/owner token/);
    expect(ownerOnlyNotice("HTTP 500")).toBeNull();
  });
});

describe("phone routes for runs and watchers", () => {
  it("maps the new hashes to their views", async () => {
    const { phoneRoute, isPhoneRoute } = await import("../src/phone-lib");
    expect(phoneRoute("#phone/runs")).toEqual({ view: "runs", taskId: null });
    expect(phoneRoute("#phone/watchers")).toEqual({ view: "watchers", taskId: null });
    expect(isPhoneRoute("#phone/runs")).toBe(true);
  });
});

describe("service worker alerts", () => {
  const ORIGIN = "https://annex.example.test";

  function loadWorker() {
    const handlers = new Map<string, (event: unknown) => void>();
    const showNotification = vi.fn(async () => undefined);
    const client = { url: `${ORIGIN}/#phone`, navigate: vi.fn(async () => client), focus: vi.fn(async () => client) };
    const clients = { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => [client]), openWindow: vi.fn(async () => null) };
    const self = { location: { origin: ORIGIN }, registration: { showNotification }, clients, skipWaiting: vi.fn(), addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler) };
    runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), { self, caches: {}, fetch: vi.fn(), URL });
    return { fire: (name: string, event: object) => handlers.get(name)!(event), showNotification, client };
  }

  it("shows each alert kind under its own title and nothing the payload adds", () => {
    const worker = loadWorker();
    const waitUntil = vi.fn();
    for (const [alert, title] of [["runs", "Run alert"], ["watchers", "Watcher alert"], ["bottlenecks", "Bottleneck warning"], ["held", "Alerts held during quiet hours"]]) {
      worker.fire("push", { data: { json: () => ({ title, alert, body: "secret" }) }, waitUntil });
    }
    expect(worker.showNotification.mock.calls.map((call) => call.slice(0, 2).map((part) => (typeof part === "string" ? part : (part as { tag: string }).tag)))).toEqual([
      ["Run alert", "alert:runs"],
      ["Watcher alert", "alert:watchers"],
      ["Bottleneck warning", "alert:bottlenecks"],
      ["Alerts held during quiet hours", "alert:held"],
    ]);
  });

  it("shows the plain notice when the kind and title do not match or the kind is unknown", () => {
    const worker = loadWorker();
    const waitUntil = vi.fn();
    worker.fire("push", { data: { json: () => ({ title: "Run alert", alert: "watchers" }) }, waitUntil });
    worker.fire("push", { data: { json: () => ({ title: "<b>x</b>", alert: "__proto__" }) }, waitUntil });
    expect(worker.showNotification.mock.calls.map((call) => call[0])).toEqual(["New activity", "New activity"]);
  });

  it("opens the runs or watchers screen when an alert is tapped", async () => {
    const worker = loadWorker();
    const waits: Promise<unknown>[] = [];
    worker.fire("notificationclick", { notification: { close: vi.fn(), data: { alert: "runs" } }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(worker.client.navigate).toHaveBeenCalledWith(`${ORIGIN}/#phone/runs`);
    worker.fire("notificationclick", { notification: { close: vi.fn(), data: { alert: "constructor" } }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(worker.client.navigate).toHaveBeenCalledTimes(1);
  });
});
