import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { lookInFolder } from "../src/folders.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

function home(): string {
  const at = realpathSync.native(mkdtempSync(join(tmpdir(), "annex-folders-")));
  for (const f of ["code/app/.git", "code/app/src/deep", "Notes", "code/item 10", "code/item 2", ".ssh/keys"]) mkdirSync(join(at, f), { recursive: true });
  writeFileSync(join(at, "secret.txt"), "x");
  return at;
}

describe("choosing a folder for a chat", () => {
  it("starts at home, lists folders only, and doesn't offer home itself", async () => {
    const at = home();
    const view = await lookInFolder("", at);
    expect(view).toMatchObject({ path: at, folders: ["code", "Notes"] });
    expect(view.opens).toBeUndefined();
    expect((await lookInFolder("~/code", at)).folders).toEqual(["app", "item 2", "item 10"]);
  });

  it("says what a chat would work in, and whether it could edit there", async () => {
    const at = home();
    expect((await lookInFolder("~/Notes", at)).opens).toEqual({ path: join(at, "Notes"), name: "Notes", editable: false });
    const app = { path: join(at, "code", "app"), name: "app", editable: true };
    expect((await lookInFolder(app.path, at)).opens).toEqual(app);
    expect((await lookInFolder(join(app.path, "src", "deep"), at)).opens).toEqual(app);
  });

  it("doesn't offer a repository that is the whole home folder", async () => {
    const at = home();
    mkdirSync(join(at, ".git"));
    expect((await lookInFolder("~/Notes", at)).opens).toBeUndefined();
  });

  it("refuses hidden folders, also through a link, and what isn't a folder", async () => {
    const at = home();
    symlinkSync(join(at, ".ssh"), join(at, "Notes", "way-in"), "junction");
    for (const path of ["~/.ssh", "~/.ssh/keys", "~/Notes/way-in"]) await expect(lookInFolder(path, at)).rejects.toThrow("off limits");
    for (const path of ["~/secret.txt", "~/nowhere"]) await expect(lookInFolder(path, at)).rejects.toThrow("not a folder");
    await expect(lookInFolder("code", at)).rejects.toThrow("whole path");
    expect(at).not.toBe(homedir());
  });
});

describe("folders over the API", () => {
  it("are for the owner at this computer only", async () => {
    const at = home();
    const config = normalizeConfig({ dataDir: join(at, "data") });
    const auth = new Auth(config.dataDir);
    const registry = new Registry(config, async () => []);
    const tasks = new TaskStore(registry, async () => "", null);
    const chats = new ChatService({ registry, turn: async () => ({ content: "", toolCalls: [] }), home: at, sandboxDir: join(at, "sbx"), repos: () => [], resolveRepo: () => null });
    const app = createApp(config, registry, tasks, auth, chats);
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const ask = (path: string, token: string, from = "127.0.0.1", extra: Record<string, string> = {}) =>
      app.request(path, { headers: { authorization: `Bearer ${token}`, ...extra } }, { incoming: { socket: { remoteAddress: from } } });
    const folder = `/api/folders?path=${encodeURIComponent(join(at, "code"))}`;

    const seen = await ask(folder, owner);
    expect(seen.status).toBe(200);
    expect(await seen.json()).toMatchObject({ path: join(at, "code"), folders: ["app", "item 2", "item 10"] });
    expect(await (await ask("/api/repos", owner)).json()).toMatchObject({ folders: true });
    expect((await ask("/api/folders?path=nowhere", owner)).status).toBe(400);

    const phone = auth.createToken("phone").token;
    expect((await ask(folder, phone)).status).toBe(403);
    expect((await ask(folder, owner, "192.0.2.9")).status).toBe(403);
    expect((await ask(folder, owner, "127.0.0.1", { "x-forwarded-for": "192.0.2.9" })).status).toBe(403);
    expect(await (await ask("/api/repos", owner, "192.0.2.9")).json()).toMatchObject({ folders: false });
  });
});
