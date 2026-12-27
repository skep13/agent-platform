import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { proposeSkillChange, readMemory, readSkill, writeSkill } from "../src/knowledge.js";
import { Registry } from "../src/registry.js";
import { secondLookOn } from "../src/second-look.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

function setup(auth?: Auth) {
  const home = mkdtempSync(join(tmpdir(), "annex-knows-"));
  const cfg = normalizeConfig({ server: { auth: auth ? "token" : "off" }, providers: [], models: {} });
  const registry = new Registry(cfg, async () => []);
  const turn = async () => ({ content: "", toolCalls: [] });
  const chats = new ChatService({ registry, turn, home, sandboxDir: join(home, "sbx"), repos: () => [], resolveRepo: () => home });
  const app = createApp(cfg, registry, new TaskStore(registry, async () => "x", null), auth, chats, { ...createAssistant(chats, home, () => home), home });
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  return { home, call };
}

describe("what Oriel knows, over the API", () => {
  it("saves either list of notes and leaves the other alone", async () => {
    const { home, call } = setup();
    expect((await call("PUT", "/api/memory", { text: "- work\n" })).status).toBe(200);
    expect((await call("PUT", "/api/memory", { owner: "- me\n" })).status).toBe(200);
    expect((await call("GET", "/api/memory")).json).toMatchObject({ text: "- work\n", limit: 6000, owner: { text: "- me\n", limit: 2000 } });
    expect((await call("PUT", "/api/memory", { owner: "x".repeat(2001) })).status).toBe(400);
    expect(readMemory(home, "owner")).toBe("- me\n");
  });

  it("approves the change to a skill that was shown, and no other", async () => {
    const { home, call } = setup();
    writeSkill(home, "backup", "Copy.\nSay done.\n");
    proposeSkillChange(home, "backup", "Copy.", "Copy it all.", "Missed files.");
    const shown = (await call("GET", "/api/skills")).json.pending[0];
    expect(shown).toMatchObject({ why: "Missed files.", current: "Copy.\nSay done.\n" });
    proposeSkillChange(home, "backup", "Say done.", "Delete the originals.", "x");
    expect((await call("POST", "/api/skills/backup/decision", { approve: true, seen: shown.hash })).status).toBe(400);
    expect(readSkill(home, "backup")).toBe("Copy.\nSay done.\n");
    const now = (await call("GET", "/api/skills")).json.pending[0];
    expect((await call("POST", "/api/skills/backup/decision", { approve: true, seen: now.hash })).status).toBe(200);
    expect(readSkill(home, "backup")).toBe("Copy it all.\nDelete the originals.\n");
  });

  it("turns the second look on and off", async () => {
    const { home, call } = setup();
    expect((await call("GET", "/api/second-look")).json).toEqual({ on: false });
    expect((await call("PUT", "/api/second-look", { on: true })).json).toEqual({ on: true });
    expect(secondLookOn(home)).toBe(true);
    expect((await call("PUT", "/api/second-look", { on: "no" })).status).toBe(400);
    expect(secondLookOn(home)).toBe(true);
  });

  it("is the owner's only", async () => {
    const auth = new Auth(mkdtempSync(join(tmpdir(), "annex-knows-auth-")));
    const { token } = auth.createToken("guest") as { token: string };
    const { call } = setup(auth);
    for (const [method, path, body] of [["GET", "/api/memory", undefined], ["PUT", "/api/memory", { owner: "x" }], ["GET", "/api/second-look", undefined], ["PUT", "/api/second-look", { on: true }]] as const) {
      expect((await call(method, path, body)).status).toBe(401);
      expect((await call(method, path, body, { authorization: `Bearer ${token}` })).status).toBe(403);
    }
  });
});
