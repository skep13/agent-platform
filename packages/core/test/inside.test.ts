import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { inside, insideRoutes, sshNames } from "../src/inside.js";
import { saveNote, writeSkill } from "../src/knowledge.js";
import type { Env } from "../src/server.js";
import { writeYou } from "../src/you.js";

const SECRET = "tok_4Zt9QmX27vLpRb81";

function setUp() {
  const home = mkdtempSync(join(tmpdir(), "annex-inside-"));
  const user = mkdtempSync(join(tmpdir(), "annex-user-"));
  const repo = mkdtempSync(join(tmpdir(), "annex-repo-"));
  writeYou(home, { name: "Ada", style: "Keep it short." });
  saveNote(home, "The site is built with Vite");
  writeSkill(home, "printer", "---\ndescription: When the printer is stuck\n---\nTurn it off.");
  writeFileSync(join(home, "lab-key"), SECRET);
  writeFileSync(join(home, "mail-token"), SECRET);
  writeFileSync(join(home, "mcp.json"), JSON.stringify({ servers: [{ name: "notes", command: "notes-server", env: { NOTES_TOKEN: SECRET } }] }));
  writeFileSync(join(repo, "AGENTS.md"), "Use tabs.");
  mkdirSync(join(user, ".ssh"));
  writeFileSync(join(user, ".ssh", "config"), `Host pi box\n  HostName pi.example\nHost *\n  User ada\n`);
  mkdirSync(join(user, ".claude"));
  writeFileSync(join(user, ".claude", "CLAUDE.md"), "Answer in British English.");
  const options = { home, user, settings: "/etc/config.yaml", repos: () => [{ name: "site", path: repo }], toolNames: () => ["mcp_notes_find", "mcp_other_x"], providers: [{ id: "lab", baseUrl: `https://ada:${SECRET}@lab.example/v1?key=${SECRET}`, apiKeyFile: join(home, "lab-key") }, { id: "near", baseUrl: "http://localhost:1/v1" }] };
  return { options, repo };
}

describe("what the agent is told and uses", () => {
  it("is all there, and no key is", () => {
    const { options, repo } = setUp();
    const seen = inside(options);
    expect(JSON.stringify(seen)).not.toContain(SECRET);
    for (const part of ["Ada", "Keep it short.", "The site is built with Vite", "printer: When the printer is stuck"]) expect(seen.told).toContain(part);
    expect(seen.servers).toEqual([{ id: "lab", address: "https://lab.example/v1", key: "saved" }, { id: "near", address: "http://localhost:1/v1", key: "none" }]);
    expect(seen.projects).toEqual([{ name: "site", path: repo, instructions: [{ name: "AGENTS.md", path: join(repo, "AGENTS.md"), text: "Use tabs." }] }]);
    expect(seen.accounts.map((f) => f.text)).toEqual(["Answer in British English."]);
    expect(seen.connectors).toEqual([{ name: "notes", command: "notes-server", asks: true, tools: ["find"] }]);
    expect(seen.keys.map((k) => k.name)).toEqual(["lab-key", "mail-token"]);
    expect(seen.machines).toEqual(["pi", "box"]);
  });

  it("is only for the owner", async () => {
    const { options } = setUp();
    const status = async (principal: Env["Variables"]["principal"]) => {
      const app = new Hono<Env>();
      app.use(async (c, next) => (c.set("principal", principal), next()));
      insideRoutes(options)(app);
      return (await app.request("/api/inside")).status;
    };
    expect(await status({ kind: "owner" })).toBe(200);
    expect(await status({ kind: "named", name: "guest" })).toBe(403);
  });

  it("reads machine names out of SSH settings", () => {
    expect(sshNames("# Host no\nhost=one\nHost two # note\nHost web-* !bad\nHost one")).toEqual(["one", "two"]);
  });
});
