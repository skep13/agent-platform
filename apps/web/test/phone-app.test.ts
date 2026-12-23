import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task, TaskEvent, TaskStatus } from "../src/api";
import { inPhoneApp, maySignInAgain, noticesSince, phoneApp, seenIn, signInAgainOnce } from "../src/phone-app";
import { phoneRoute, reloadOnSignInLink, signInLink, takeSignInLink } from "../src/phone-lib";

const KEY = "0f".repeat(32);
const AT = "2026-12-23T12:00:00.000Z";
const approval = (id: string): TaskEvent => ({ type: "approval", at: AT, id, command: "rm -rf build", reason: "outside the list" });
const task = (id: string, status: TaskStatus, events: TaskEvent[] = []): Task => ({ id, prompt: "secret plan", status, skill: null, createdAt: AT, updatedAt: AT, result: null, events });
const seen = (...tasks: Task[]) => seenIn(tasks, tasks);

function asApp(invoke = vi.fn(async (..._given: unknown[]): Promise<unknown> => true)) {
  const kept = new Map<string, string>();
  vi.stubGlobal("window", { __ANNEX_PHONE_APP__: { key: async () => KEY }, __TAURI__: { core: { invoke } } });
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) });
  return invoke;
}

afterEach(() => vi.unstubAllGlobals());

describe("the sign-in link of the apps", () => {
  it("opens the phone view for the phone app and the front page for the desktop app", () => {
    expect(signInLink("#login=abc_-1&view=phone")).toEqual({ token: "abc_-1", next: "#phone" });
    expect(signInLink("#login=abc_-1")).toEqual({ token: "abc_-1", next: "" });
    expect(phoneRoute("#phone").view).toBe("approvals");
    for (const hash of ["", "#phone", "#login=", "#login=abc&view=tasks"]) expect(signInLink(hash), hash).toBeNull();
  });

  it("takes the token out of the address, and leaves other addresses alone", () => {
    const replaceState = vi.fn();
    const at = (hash: string) => takeSignInLink({ location: { hash, pathname: "/", search: "?a=1" }, history: { replaceState } });
    expect(at("#phone/ask")).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
    expect(at("#login=abc_-1&view=phone")).toBe("abc_-1");
    expect(replaceState.mock.calls).toEqual([[null, "", "/?a=1#phone"]]);
  });

  it("is used too when it reaches a page that is already open, as after the core restarted", () => {
    const reload = vi.fn();
    const page = Object.assign(new EventTarget(), { location: { hash: "#phone/ask", reload } });
    reloadOnSignInLink(page);
    page.dispatchEvent(new Event("hashchange"));
    expect(reload).not.toHaveBeenCalled();
    page.location.hash = "#login=abc&view=phone";
    page.dispatchEvent(new Event("hashchange"));
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe("the bridge to the phone app", () => {
  it("is there only in the phone app, not in the desktop app or a browser", () => {
    vi.stubGlobal("window", {});
    expect(inPhoneApp()).toBe(false);
    vi.stubGlobal("window", { __TAURI__: { core: { invoke: vi.fn() } } });
    expect(inPhoneApp()).toBe(false);
    vi.stubGlobal("window", { __ANNEX_PHONE_APP__: { key: async () => KEY } });
    expect(inPhoneApp()).toBe(false);
    asApp();
    expect(inPhoneApp()).toBe(true);
  });

  it("passes on what the app says went wrong", async () => {
    asApp(vi.fn(async () => { throw "not allowed"; }));
    await expect(phoneApp.setNotifications(true)).rejects.toThrow("not allowed");
  });

  it("asks for the page's key at every call, and calls nothing when the app gives none", async () => {
    const invoke = asApp();
    const key = vi.fn(async () => "first");
    vi.stubGlobal("window", { __ANNEX_PHONE_APP__: { key }, __TAURI__: { core: { invoke } } });
    await phoneApp.signOut();
    key.mockResolvedValueOnce("second");
    await phoneApp.signOut();
    key.mockRejectedValueOnce(new Error("The app did not answer this page."));
    await expect(phoneApp.signOut()).rejects.toThrow("did not answer");
    expect(invoke.mock.calls).toEqual([["sign_out", { page: "first" }], ["sign_out", { page: "second" }]]);
  });

  it("signs in again once, and not in a loop", async () => {
    const invoke = asApp();
    expect(await signInAgainOnce()).toBe(true);
    expect(await signInAgainOnce()).toBe(false);
    expect(invoke.mock.calls).toEqual([["sign_in_again", { page: KEY }]]);
    expect(maySignInAgain("1000", 30_999)).toBe(false);
    expect(maySignInAgain("1000", 31_000)).toBe(true);
  });
});

describe("notices in the phone app", () => {
  it("tells of a new approval, a finished and a failed task, once each", () => {
    const before = seen(task("a", "running"), task("b", "running"), task("c", "running"));
    const now = seen(task("a", "running", [approval("1")]), task("b", "awaiting_approval"), task("c", "failed"), task("d", "running"));
    expect(noticesSince(before, now)).toEqual(["approval", "finished", "failed"]);
    expect(noticesSince(now, now)).toEqual([]);
  });

  it("says nothing about an answered approval or a task the owner settled", () => {
    const before = seen(task("a", "running", [approval("1")]), task("b", "awaiting_approval"));
    const now = seen(task("a", "running", [approval("1"), { type: "approval_answer", at: AT, id: "1", decision: "once" }]), task("b", "approved"));
    expect(noticesSince(before, now)).toEqual([]);
  });

  it("sends the kind only, never the task's words", async () => {
    const invoke = asApp();
    for (const notice of noticesSince(seen(), seen(task("a", "running", [approval("1")])))) await phoneApp.notify(notice);
    expect(invoke.mock.calls).toEqual([["notify_task", { page: KEY, notice: "approval" }]]);
  });
});
