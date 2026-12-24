import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Task, TaskEvent } from "../src/api";
import { TaskView, type TaskActions } from "../src/App";
import { BrowserPanel, reasonForNoPicture } from "../src/task-browser";

const at = "2026-12-23T00:00:00.000Z";
const opened = (title: string, address = "https://shop.example/a?b=1"): TaskEvent => ({ type: "browser", at, phase: "page", address, title });
const closed: TaskEvent = { type: "browser", at, phase: "closed", reason: "it opened more than 50 pages, the limit for one job", pages: 51, bytes: 10 };
const task = (events: TaskEvent[], extra: Partial<Task> = {}): Task => ({ id: "t1", prompt: "look", status: "running", skill: "code", createdAt: at, updatedAt: at, result: null, events, ...extra });
const actions: TaskActions = { stop: vi.fn(), cancel: vi.fn(), approve: vi.fn(), reject: vi.fn(), answer: vi.fn() };
const html = (shown: Task) => renderToStaticMarkup(createElement(TaskView, { task: shown, actions }));

describe("a job's browser on its page", () => {
  it("shows the page it is on with its whole address and a picture, and each page as a step", () => {
    const shown = html(task([opened("First"), opened("Second <b>")]));
    expect(shown).toContain("In the browser: <b>First</b>");
    expect(shown).toContain("https://shop.example/a?b=1");
    const panel = /<section class="result task-browser".*?<\/section>/.exec(shown)![0];
    expect(panel).toContain("Second &lt;b&gt;");
    expect(panel).toContain('src="/api/tasks/t1/browser/picture?turn=0"');
  });

  it("learns from the core why there is no picture", async () => {
    const answers = [new Response(JSON.stringify({ error: "This page holds a secret" }), { status: 409 }), new Response("x", { status: 200 }), new Response("not json", { status: 502 })];
    vi.stubGlobal("fetch", async () => answers.shift());
    expect([await reasonForNoPicture("/a"), await reasonForNoPicture("/a"), await reasonForNoPicture("/a")]).toEqual(["This page holds a secret", "", ""]);
    vi.unstubAllGlobals();
  });

  it("says why there is no picture in its place, and nothing once there is one", () => {
    const view = (hasPicture: boolean) => renderToStaticMarkup(createElement(BrowserPanel, { page: { title: "Shop", address: "https://shop.example/" }, url: "/picture", hasPicture, reason: "This page holds a secret" }));
    expect(view(false)).toMatch(/<img[^>]* hidden=""[^>]*\/><p class="muted">This page holds a secret<\/p>/);
    expect(view(true)).not.toMatch(/hidden|This page holds a secret/);
  });

  it("has no panel when there is no browser, when it closed or when the job is over", () => {
    for (const shown of [task([]), task([opened("First"), closed]), task([opened("First")], { status: "awaiting_approval" })]) expect(html(shown)).not.toContain("task-browser");
    expect(html(task([opened("First"), closed]))).toContain("It stopped because it opened more than 50 pages");
  });
});
