import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Task, TaskEvent } from "../src/api";
import { TaskView, type TaskActions } from "../src/App";
import { Sources, taskPreviews, type Preview } from "../src/preview-pane";

const at = "2026-12-23T00:00:00.000Z";
const preview = (id: string, extra: Partial<Preview> = {}): Preview => ({ id: id.repeat(22), task: "t1", kind: "site", title: `Shop ${id}`, entry: "index.html", from: "site/index.html", created: at, ...extra });
const showing = (...previews: Preview[]): TaskEvent[] => previews.map((shown) => ({ type: "preview", at, preview: shown }));
const task = (events: TaskEvent[], extra: Partial<Task> = {}): Task => ({ id: "t1", prompt: "make a shop", status: "awaiting_approval", skill: "code", createdAt: at, updatedAt: at, result: null, events, ...extra });
const actions: TaskActions = { stop: vi.fn(), cancel: vi.fn(), approve: vi.fn(), reject: vi.fn(), answer: vi.fn() };
const page = (shown: Task) => renderToStaticMarkup(createElement(TaskView, { task: shown, actions }));

describe("a task's page", () => {
  it("shows the newest preview in the pane chats use, sandboxed the same way", () => {
    const html = page(task(showing(preview("a"), preview("b"))));
    const frame = /<iframe [^>]*>/.exec(html)![0];
    expect(frame).toContain(`src="/api/previews/${"b".repeat(22)}/"`);
    expect(frame).toContain('sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms"');
    expect(html).toContain("Showed a site: <b>Shop a</b>");
  });

  it("gives a local-only job's preview no window and no tab of its own", () => {
    const html = page(task(showing(preview("a", { offline: true }))));
    expect(html).toContain('sandbox="allow-scripts allow-forms"');
    expect(html).not.toContain("Open ↗");
  });

  it("has no pane when there is nothing to show, or the job was rejected and its previews deleted", () => {
    expect(page(task([]))).not.toContain("preview-body");
    expect(page(task(showing(preview("a")), { status: "rejected" }))).not.toContain("<iframe");
  });

  it("offers only the previews the core still keeps", () => {
    const many = Array.from({ length: 52 }, (_, i) => preview("a", { id: String(i).padStart(22, "0") }));
    expect(taskPreviews(task(showing(...many))).map((p) => p.id)).toEqual(many.slice(-50).map((p) => p.id));
  });
});

it("says where a source was not read: in the chat, or in the job", () => {
  const sources = [{ title: "One", url: "https://a.example/", read: false }];
  expect(renderToStaticMarkup(createElement(Sources, { sources }))).toContain("not read in this chat");
  expect(renderToStaticMarkup(createElement(Sources, { sources, inJob: true }))).toContain("not read in this job");
});
