import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type { Task, TaskEvent, TaskSummary } from "../src/api";
import { base64UrlBytes, detailsToLoad, isPhoneRoute, pendingApprovals, phoneRoute } from "../src/phone-lib";

type Approval = Extract<TaskEvent, { type: "approval" }>;

function summary(id: string, status: TaskSummary["status"]): TaskSummary {
  return { id, prompt: `prompt ${id}`, status, skill: null, createdAt: "2026-12-16T00:00:00Z", updatedAt: "2026-12-16T00:00:00Z", result: null };
}

function task(id: string, events: TaskEvent[], status: Task["status"] = "running"): Task {
  return { ...summary(id, status), events };
}

const ask = (id: string): Approval => ({ type: "approval", at: "2026-12-16T00:00:00Z", id, command: "uname -s", reason: "not on the list" });

describe("approvals inbox", () => {
  it("lists every unanswered approval across all active tasks", () => {
    const one = task("task-one", [ask("a1"), ask("a2")]);
    const two = task("task-two", [ask("b1")], "queued");
    expect(pendingApprovals([one, two]).map((item) => `${item.task.id}:${item.approval.id}`)).toEqual(["task-one:a1", "task-one:a2", "task-two:b1"]);
  });

  it("drops answered approvals and those of tasks that are no longer running", () => {
    const answered = task("task-one", [ask("a1"), { type: "approval_answer", at: "2026-12-16T00:00:01Z", id: "a1", decision: "deny" }, ask("a2")]);
    expect(pendingApprovals([answered]).map((item) => item.approval.id)).toEqual(["a2"]);
    expect(pendingApprovals([task("gone", [ask("x")], "stopped"), task("over", [ask("y")], "failed")])).toEqual([]);
  });
});

describe("phone routes", () => {
  it("maps hashes to views and task deep links", () => {
    expect(phoneRoute("#phone")).toEqual({ view: "approvals", taskId: null });
    expect(phoneRoute("#phone/ask")).toEqual({ view: "ask", taskId: null });
    expect(phoneRoute("#phone/follow")).toEqual({ view: "follow", taskId: null });
    expect(phoneRoute("#phone/task/0b5c-9f1e")).toEqual({ view: "follow", taskId: "0b5c-9f1e" });
  });

  it("claims only #phone and the hashes under it", () => {
    expect(["#phone", "#phone/ask", "#phone/task/x"].every(isPhoneRoute)).toBe(true);
    expect(["", "#tasks", "#phoney", "#login=abc"].some(isPhoneRoute)).toBe(false);
  });

  it("refuses task ids that are not plain ids", () => {
    for (const hash of ["#phone/task/../secret", "#phone/task/a%2Fb", "#phone/task/", "#phone/task/a/b", "#phone/elsewhere"]) {
      expect(phoneRoute(hash).taskId).toBeNull();
    }
  });
});

describe("the tabs on a narrow screen", () => {
  const css = readFileSync(new URL("../src/phone.css", import.meta.url), "utf8").replaceAll("\r\n", "\n").split("\n");
  const ruleOf = (selector: string) => css.find((line) => line.startsWith(`${selector} {`)) ?? "";

  it("stay in one row that scrolls sideways, as wide as their words", () => {
    expect(ruleOf(".phone-tabs")).toMatch(/overflow-x: auto;/);
    expect(ruleOf(".phone-tabs a")).toMatch(/flex: \d+ 0 auto; white-space: nowrap;/);
  });
});

describe("what the phone fetches", () => {
  it("loads full details only for active tasks and the one being followed", () => {
    const list = [summary("run", "running"), summary("wait", "queued"), summary("old", "done"), summary("review", "awaiting_approval"), summary("open", "failed")];
    expect(detailsToLoad(list, "open")).toEqual(["run", "wait", "open"]);
    expect(detailsToLoad(list, "run")).toEqual(["run", "wait"]);
    expect(detailsToLoad(list, null)).toEqual(["run", "wait"]);
  });
});

describe("push key decoding", () => {
  it("turns an unpadded base64url key into bytes", () => {
    expect([...base64UrlBytes("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
  });
});

describe("service worker", () => {
  const ORIGIN = "https://annex.example.test";

  function loadWorker(network: () => Promise<unknown> = async () => "network") {
    const handlers = new Map<string, (event: unknown) => void>();
    const shell = { match: vi.fn(async (path: string) => `cached ${path}`), addAll: vi.fn(async () => undefined) };
    const caches = { open: vi.fn(async () => shell), keys: vi.fn(async () => ["phone-shell-old", "phone-shell-test", "unrelated"]), delete: vi.fn(async () => true), match: vi.fn(async (path: string) => `cached ${path}`) };
    const showNotification = vi.fn(async () => undefined);
    const client = { url: `${ORIGIN}/#phone`, navigate: vi.fn(async () => client), focus: vi.fn(async () => client) };
    const clients = { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => [client]), openWindow: vi.fn(async () => null) };
    const self = { location: { origin: ORIGIN }, registration: { showNotification }, clients, skipWaiting: vi.fn(async () => undefined), addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler) };
    const fetch = vi.fn(network);
    const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8")
      .replace("const SHELL = [];", `const SHELL = ${JSON.stringify(["/", "/index.html", "/assets/app.js"])};`)
      .replace("phone-shell-development", "phone-shell-test");
    runInNewContext(source, { self, caches, fetch, URL });
    const fire = (name: string, event: object) => handlers.get(name)!(event);
    return { fire, caches, shell, fetch, showNotification, client, clients };
  }

  const fetchEvent = (path: string, method = "GET") => {
    const respondWith = vi.fn();
    return { event: { request: { url: new URL(path, ORIGIN).href, method }, respondWith }, respondWith };
  };

  it("leaves API calls, query strings, other origins, writes and unknown paths to the network untouched", () => {
    const worker = loadWorker();
    for (const [path, method] of [["/api/tasks", "GET"], ["/api/push/public-key", "GET"], ["/api/events", "GET"], ["/?token=secret", "GET"], ["/assets/app.js?v=1", "GET"], ["/", "POST"], ["/unknown.js", "GET"], ["https://other.example.test/", "GET"]] as const) {
      const { event, respondWith } = fetchEvent(path, method);
      worker.fire("fetch", event);
      expect(respondWith).not.toHaveBeenCalled();
    }
    expect(worker.caches.open).not.toHaveBeenCalled();
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("caches only the shell on install and clears its own old caches on activate", async () => {
    const worker = loadWorker();
    const waits: Promise<unknown>[] = [];
    worker.fire("install", { waitUntil: (p: Promise<unknown>) => waits.push(p) });
    worker.fire("activate", { waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(worker.shell.addAll).toHaveBeenCalledWith(["/", "/index.html", "/assets/app.js"]);
    expect(worker.caches.delete.mock.calls).toEqual([["phone-shell-old"]]);
  });

  it("serves built assets from the cache and the page from the network, falling back to the cache offline", async () => {
    const online = loadWorker();
    const asset = fetchEvent("/assets/app.js");
    online.fire("fetch", asset.event);
    expect(await asset.respondWith.mock.calls[0]![0]).toBe("cached /assets/app.js");
    const page = fetchEvent("/");
    online.fire("fetch", page.event);
    expect(await page.respondWith.mock.calls[0]![0]).toBe("network");
    const offline = loadWorker(async () => { throw new TypeError("offline"); });
    const fallback = fetchEvent("/");
    offline.fire("fetch", fallback.event);
    expect(await fallback.respondWith.mock.calls[0]![0]).toBe("cached /");
  });

  it("shows only a known title with a safe deep link, and a plain notice for anything else", async () => {
    const worker = loadWorker();
    const waitUntil = vi.fn();
    worker.fire("push", { data: { json: () => ({ title: "Approval requested", taskId: "task-one", body: "secret" }) }, waitUntil });
    worker.fire("push", { data: { json: () => ({ title: "<b>secret</b>", taskId: "../unsafe" }) }, waitUntil });
    worker.fire("push", { data: { json: () => { throw new SyntaxError("not json"); } }, waitUntil });
    worker.fire("push", { data: null, waitUntil });
    expect(worker.showNotification.mock.calls).toEqual([
      ["Approval requested", { icon: "/icon-192.png", tag: "task-one:Approval requested", data: { taskId: "task-one" } }],
      ["New activity", { icon: "/icon-192.png", tag: "activity", data: {} }],
      ["New activity", { icon: "/icon-192.png", tag: "activity", data: {} }],
      ["New activity", { icon: "/icon-192.png", tag: "activity", data: {} }],
    ]);
  });

  it("opens the task when a notification is tapped, and ignores unsafe ids", async () => {
    const worker = loadWorker();
    const waits: Promise<unknown>[] = [];
    const close = vi.fn();
    worker.fire("notificationclick", { notification: { close, data: { taskId: "task-one" } }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(worker.client.navigate).toHaveBeenCalledWith(`${ORIGIN}/#phone/task/task-one`);
    worker.fire("notificationclick", { notification: { close, data: { taskId: "../x" } }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(worker.client.navigate).toHaveBeenCalledTimes(1);
    expect(worker.client.focus).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
  });
});
