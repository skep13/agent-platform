import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Task } from "../src/api";
import { TaskView, type TaskActions } from "../src/App";
import { choiceFor, fieldsOf, isNewSince, LIMITS, NO_FIELDS, secretBody, SecretsForm, type SecretsState, type StoredSecret } from "../src/secrets-panel";

const at = "2026-12-23T00:00:00.000Z";
const VALUE = "tok_4Zt9QmX27vLpRb81";
const stored = (extra: Partial<StoredSecret> = {}): StoredSecret => ({ name: "github", createdAt: at, hosts: ["api.github.com"], header: "Authorization: Bearer {secret}", programs: [], env: null, projects: ["shop"], jobs: [], tokens: false, ...extra });
const form = (state: Partial<SecretsState>) =>
  renderToStaticMarkup(createElement(SecretsForm, { state: { secrets: [], canStore: true, problem: null, fields: NO_FIELDS, failure: "", busy: false, ...state }, change: vi.fn(), save: vi.fn(), edit: vi.fn(), remove: vi.fn() }));

describe("the secrets panel", () => {
  it("lists what is stored by name, with where it goes and who may use it", () => {
    const html = form({ secrets: [stored(), stored({ name: "cli-key", hosts: [], programs: ["gh"], env: "GH_TOKEN", projects: [], jobs: [], tokens: true })] });
    expect(html).toContain("Sent to api.github.com. Used by projects shop.");
    expect(html).toContain("Handed to gh as GH_TOKEN. Used by nobody yet, named tokens too.");
  });

  it("types the value hidden and starts every change without it", () => {
    expect(form({})).toMatch(/<input[^>]*type="password"[^>]*autoComplete="new-password"[^>]*required=""[^>]*value=""/i);
    expect(fieldsOf(stored())).toMatchObject({ name: "github", value: "", hosts: "api.github.com", projects: "shop" });
  });

  it("asks for the owner's word on a listed program only when there is one, and forgets it with every change", () => {
    expect(form({})).not.toContain("start no other program");
    expect(form({ fields: { ...NO_FIELDS, programs: "gh" } })).toContain("start no other program");
    expect(secretBody({ ...NO_FIELDS, programs: "gh", env: "GH_TOKEN", trustPrograms: true })).toMatchObject({ programs: ["gh"], trustPrograms: true });
    expect(fieldsOf(stored({ programs: ["gh"] })).trustPrograms).toBe(false);
  });

  it("says which listed program changed", () => {
    expect(form({ secrets: [stored({ changed: [{ program: "gh", path: "/usr/bin/gh", what: "it is no longer there" }] })] })).toContain("gh (/usr/bin/gh) changed: it is no longer there.");
  });

  it("says what stays outside the protection before Save", () => {
    const html = form({});
    expect(html).toContain(LIMITS);
    expect(html.indexOf(LIMITS)).toBeLessThan(html.indexOf(">Save<"));
  });

  it("names the programs that run without the shield, and saves only with a choice", () => {
    const running = [{ id: "c1", what: "npm run watch", since: at }];
    const html = form({ running });
    expect(html).toContain("npm run watch");
    expect(html).toContain("Stop them and save");
    expect(html).toContain("Let them go on and save");
    expect(html).not.toContain(">Save<");
    expect(choiceFor("stop", running)).toEqual({ stopRunning: true });
    expect(choiceFor("keep", running)).toEqual({ keepRunning: ["c1"] });
    expect(choiceFor(undefined, running)).toEqual({});
    expect(isNewSince(running, running)).toBe(false);
    expect(isNewSince(running, [])).toBe(false);
    expect(isNewSince(running, [...running, { ...running[0]!, id: "c2" }])).toBe(true);
  });

  it("offers no form where nothing can be stored, and says why", () => {
    const html = form({ canStore: false, problem: "This machine has no sandbox" });
    expect(html).toContain("This machine has no sandbox");
    expect(html).not.toContain("<form");
  });

  it("sends lists, and leaves out what was not filled in", () => {
    expect(secretBody({ ...NO_FIELDS, name: "github", value: VALUE, hosts: "api.github.com, , uploads.github.com", projects: "shop" })).toEqual({ value: VALUE, hosts: ["api.github.com", "uploads.github.com"], header: "Authorization: Bearer {secret}", programs: [], projects: ["shop"], jobs: [], tokens: false });
  });
});

describe("a task's timeline", () => {
  it("names the secret that was used and what for", () => {
    const actions: TaskActions = { stop: vi.fn(), cancel: vi.fn(), approve: vi.fn(), reject: vi.fn(), answer: vi.fn() };
    const task: Task = { id: "t1", prompt: "ask", status: "running", skill: "code", createdAt: at, updatedAt: at, result: null, events: [{ type: "secret", at, name: "github", use: "GET https://api.github.com/user" }] };
    const html = renderToStaticMarkup(createElement(TaskView, { task, actions }));
    expect(html).toContain("Used the secret <b>github</b>");
    expect(html).toContain("GET https://api.github.com/user");
  });
});
