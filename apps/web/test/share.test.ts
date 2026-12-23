import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type Task } from "../src/api";
import { TaskView, type TaskActions } from "../src/App";
import { PreviewPane, type Preview } from "../src/preview-pane";
import { linksTo, ShareForm, type ShareFormState } from "../src/share-box";

const at = "2026-12-23T00:00:00.000Z";
const actions: TaskActions = { stop: vi.fn(), cancel: vi.fn(), approve: vi.fn(), reject: vi.fn(), answer: vi.fn() };
const task = (extra: Partial<Task> = {}): Task => ({ id: "t1", prompt: "ask", status: "awaiting_approval", skill: "answer", createdAt: at, updatedAt: at, result: "Paris.", events: [], ...extra });
const page = (shown: Task) => renderToStaticMarkup(createElement(TaskView, { task: shown, actions }));
const preview = (extra: Partial<Preview> = {}): Preview => ({ id: "a".repeat(22), kind: "site", title: "Shop", entry: "index.html", from: "site/index.html", created: at, ...extra });
const pane = (shown: Preview) => renderToStaticMarkup(createElement(PreviewPane, { previews: [shown], current: null, pick: vi.fn() }));
const share = (id: string, of: { task: string } | { preview: string }) => ({ id, of, title: "Shop", created: at, expires: "2026-12-30T00:00:00.000Z" });
const HERE = { elsewhere: false, note: "The link opens only on this computer." };
const form = (state: Partial<ShareFormState>) => renderToStaticMarkup(createElement(ShareForm, { state: { days: 7, links: [], reach: HERE, made: null, problem: "", busy: false, ...state }, setDays: vi.fn(), make: vi.fn(), revoke: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

describe("where a link can be made", () => {
  it("is offered for a finished task and for a preview, closed until the owner opens it", () => {
    for (const status of ["awaiting_approval", "done", "approved"] as const) expect(page(task({ status }))).toContain("Share this answer");
    expect(pane(preview())).toContain("Share this preview");
    expect(page(task())).not.toContain("<details open");
  });

  it("is not offered for unfinished, rejected or local-only work", () => {
    for (const status of ["queued", "running", "rejected", "stopped", "failed"] as const) expect(page(task({ status }))).not.toContain("Share this answer");
    expect(page(task({ result: null }))).not.toContain("Share this answer");
    expect(page(task({ workedLocalOnly: true }))).not.toContain("Share this answer");
    expect(pane(preview({ offline: true }))).not.toContain("Share this preview");
  });
});

describe("the share form", () => {
  it("says where the link opens before it is made, and chooses 7 days of at most 30", () => {
    const html = form({});
    expect(html).toContain(HERE.note);
    expect(html).toContain("Anyone with the link");
    expect(html).toMatch(/<input[^>]*type="number"[^>]*min="1"[^>]*max="30"[^>]*value="7"/);
  });

  it("shows a new link once with its end date, and each earlier link only by its end date", () => {
    const html = form({ made: { share: share("s1", { task: "t1" }), url: "https://annex.example.com/api/shared/TOKEN" }, links: [share("s1", { task: "t1" })] });
    expect(html).toContain("https://annex.example.com/api/shared/TOKEN");
    expect(html).toContain("shown only now");
    expect(html).toContain("2026-12-30");
    expect(html).toContain("Revoke");
    expect(form({ links: [share("s1", { task: "t1" })] })).not.toContain("/api/shared/");
  });

  it("shows why the core refused", () => {
    expect(form({ problem: "This is local-only work, so it cannot be shared." })).toContain("cannot be shared");
  });

  it("lists only the links to what is shown", () => {
    const links = [share("a", { task: "t1" }), share("b", { task: "t2" }), share("c", { preview: "t1" })];
    expect(linksTo({ task: "t1" }, links).map((l) => l.id)).toEqual(["a"]);
    expect(linksTo({ preview: "t1" }, links).map((l) => l.id)).toEqual(["c"]);
  });
});

it("asks the core for a link with the id and the days, nothing more", async () => {
  const asked = vi.fn(async (_path: string, _init?: RequestInit) => new Response("{}", { status: 201 }));
  vi.stubGlobal("fetch", asked);
  await api.makeShare({ task: "t1" }, 3);
  await api.revokeShare("s1");
  expect(asked.mock.calls.map(([path, init]) => [path, init?.method, init?.body])).toEqual([["/api/shares", "POST", '{"task":"t1","days":3}'], ["/api/shares/s1", "DELETE", undefined]]);
});
