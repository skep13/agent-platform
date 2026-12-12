import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import { jailAvailable } from "../src/jail.js";
import { listPending, proposeSkill, readSkill, writeSkill } from "../src/knowledge.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { decideStoreEntry, installStoreEntry, listStore, readStoreEntry, runStoreCheck } from "../src/skill-store.js";
import { DEFAULT_MAX_REVISIONS, TaskStore } from "../src/tasks.js";

const posix = process.platform !== "win32";
const ownerToken = (auth: Auth) => readFileSync(auth.ownerTokenPath, "utf8").trim();
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const json = { "content-type": "application/json" };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "annex-store-"));
  const storeDir = join(root, "skill-store");
  const home = join(root, "home");
  mkdirSync(storeDir, { recursive: true });
  return { root, storeDir, home };
}

function entry(
  storeDir: string,
  name: string,
  opts: { description?: string; category?: string; check?: string | null; body?: string } = {},
): string {
  const dir = join(storeDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    opts.body ?? `---\nname: ${name}\ndescription: ${opts.description ?? `Does ${name}.`}\ncategory: ${opts.category ?? "files"}\n---\n\n1. Do the thing.\n2. Check the result.\n`,
  );
  if (opts.check !== null) writeFileSync(join(dir, "check.sh"), opts.check ?? "#!/bin/sh\nexit 0\n");
  return dir;
}

const decide = (storeDir: string, home: string, name: string, ok: boolean) => decideStoreEntry(storeDir, home, name, ok, readStoreEntry(storeDir, home, name).hash);

describe("skills store", () => {
  it("lists new entries as publish requests with their front matter", () => {
    const { storeDir, home } = fixture();
    entry(storeDir, "count-lines", { description: "Count the lines in files.", category: "files" });
    entry(storeDir, "no-front-matter", { body: "Just text, no front matter.\n", check: null });
    mkdirSync(join(storeDir, "Bad_Name"), { recursive: true }); // not a valid name: ignored
    const entries = listStore(storeDir, home);
    expect(entries.map((e) => e.name)).toEqual(["count-lines", "no-front-matter"]);
    expect(entries[0]).toMatchObject({ status: "request", modified: false, hasCheck: true, category: "files", description: "Count the lines in files." });
    expect(entries[1]).toMatchObject({ status: "request", hasCheck: false, category: "general" });
  });

  it("accepts an entry, then installs it as a skill the agent can read", () => {
    const { storeDir, home } = fixture();
    entry(storeDir, "tidy-downloads", { check: "#!/bin/sh\nexit 0\n" });
    expect(decide(storeDir, home, "tidy-downloads", true).status).toBe("published");
    expect(installStoreEntry(storeDir, home, "tidy-downloads")).toEqual({ name: "tidy-downloads", replaced: false });
    expect(readSkill(home, "tidy-downloads")).toContain("Do the thing.");
    expect(existsSync(join(home, "skills", "tidy-downloads", "check.sh"))).toBe(true);
    expect(installStoreEntry(storeDir, home, "tidy-downloads")).toEqual({ name: "tidy-downloads", replaced: true });
  });

  it("rejects an entry: hidden, stays rejected, and cannot be installed", () => {
    const { storeDir, home } = fixture();
    entry(storeDir, "spam-skill");
    expect(decide(storeDir, home, "spam-skill", false).status).toBe("rejected");
    expect(listStore(storeDir, home).map((e) => e.name)).toEqual([]); // hidden by default
    expect(listStore(storeDir, home, { status: "rejected" }).map((e) => e.name)).toEqual(["spam-skill"]);
    expect(listStore(storeDir, home, { status: "all" }).map((e) => e.name)).toEqual(["spam-skill"]);
    expect(() => installStoreEntry(storeDir, home, "spam-skill")).toThrow(/not published/);
  });

  it("sends a changed skill back to being a request, whatever was decided before", () => {
    const { storeDir, home } = fixture();
    const dir = entry(storeDir, "growing");
    decide(storeDir, home, "growing", true);
    expect(listStore(storeDir, home)[0]).toMatchObject({ status: "published", modified: false });
    writeFileSync(join(dir, "SKILL.md"), readFileSync(join(dir, "SKILL.md"), "utf8") + "\n3. A new step.\n");
    expect(listStore(storeDir, home)[0]).toMatchObject({ status: "request", modified: true });
    expect(() => installStoreEntry(storeDir, home, "growing")).toThrow(/not published/);
    decide(storeDir, home, "growing", true);
    expect(listStore(storeDir, home)[0]).toMatchObject({ status: "published", modified: false });

    entry(storeDir, "rejected-one");
    decide(storeDir, home, "rejected-one", false);
    writeFileSync(join(storeDir, "rejected-one", "check.sh"), "#!/bin/sh\nexit 1\n");
    expect(listStore(storeDir, home, { status: "all" }).find((e) => e.name === "rejected-one")).toMatchObject({ status: "request", modified: true });
  });

  it("refuses a decision on a version that changed after it was read", () => {
    const { storeDir, home } = fixture();
    const dir = entry(storeDir, "moving");
    const { hash } = readStoreEntry(storeDir, home, "moving");
    writeFileSync(join(dir, "SKILL.md"), "something else entirely\n");
    expect(() => decideStoreEntry(storeDir, home, "moving", true, hash)).toThrow(/changed since/);
    expect(listStore(storeDir, home)[0]).toMatchObject({ status: "request" });
  });

  it("does not replace the owner's own skill of the same name unless told to", () => {
    const { storeDir, home } = fixture();
    entry(storeDir, "mine");
    decide(storeDir, home, "mine", true);
    writeSkill(home, "mine", "My own version.");
    expect(readStoreEntry(storeDir, home, "mine").installed).toBe("different");
    expect(() => installStoreEntry(storeDir, home, "mine")).toThrow(/different skill/);
    expect(readSkill(home, "mine")).toBe("My own version.");
    expect(installStoreEntry(storeDir, home, "mine", true).replaced).toBe(true);
    expect(readStoreEntry(storeDir, home, "mine").installed).toBe("same");
  });

  it("does not let the 10-proposal limit block store requests, and keeps the limit for agent proposals", () => {
    const { storeDir, home } = fixture();
    for (let i = 0; i < 12; i++) entry(storeDir, `skill-${String(i).padStart(2, "0")}`);
    expect(listStore(storeDir, home)).toHaveLength(12);
    for (let i = 0; i < 10; i++) proposeSkill(home, `agent-${i}`, `body ${i}`);
    expect(listPending(home)).toHaveLength(10);
    expect(() => proposeSkill(home, "agent-10", "body 10")).toThrow(/Too many/);
    expect(listStore(storeDir, home)).toHaveLength(12); // still all there
  });

  it("searches by words and filters by category", () => {
    const { storeDir, home } = fixture();
    entry(storeDir, "zip-photos", { description: "Put photos in a zip.", category: "files" });
    entry(storeDir, "git-rescue", { description: "Recover a deleted commit.", category: "git" });
    expect(listStore(storeDir, home, { q: "zip" }).map((e) => e.name)).toEqual(["zip-photos"]);
    expect(listStore(storeDir, home, { q: "GIT" }).map((e) => e.name)).toEqual(["git-rescue"]);
    expect(listStore(storeDir, home, { category: "git" }).map((e) => e.name)).toEqual(["git-rescue"]);
    expect(listStore(storeDir, home, { q: "nothing matches this" })).toEqual([]);
  });

  it("reads one entry with its full text and check.sh", () => {
    const { storeDir, home } = fixture();
    entry(storeDir, "readable", { check: "#!/bin/sh\necho checked\n" });
    const { entry: e, body, check } = readStoreEntry(storeDir, home, "readable");
    expect(e.name).toBe("readable");
    expect(body).toContain("Do the thing.");
    expect(check).toContain("echo checked");
    expect(() => readStoreEntry(storeDir, home, "ghost")).toThrow(/No store entry/);
    expect(() => readStoreEntry(storeDir, home, "../escape")).toThrow(/lower-case/);
  });

  it.runIf(jailAvailable())("runs check.sh in a temporary folder and remembers the result", async () => {
    const { storeDir, home } = fixture();
    entry(storeDir, "passing", { check: "#!/bin/sh\npwd > where.txt\necho hello\n" });
    entry(storeDir, "failing", { check: "#!/bin/sh\necho bad\nexit 3\n" });
    entry(storeDir, "slow", { check: "#!/bin/sh\nsleep 5\n" });
    entry(storeDir, "no-check", { check: null });

    const pass = await runStoreCheck(storeDir, home, "passing");
    expect(pass).toMatchObject({ status: "pass", exitCode: 0 });
    expect(pass.output).toContain("hello");
    const fail = await runStoreCheck(storeDir, home, "failing");
    expect(fail).toMatchObject({ status: "fail", exitCode: 3 });
    expect(fail.output).toContain("bad");
    const slow = await runStoreCheck(storeDir, home, "slow", 300);
    expect(slow.status).toBe("error");
    expect(slow.output).toContain("Timed out");
    await expect(runStoreCheck(storeDir, home, "no-check")).rejects.toThrow(/no check.sh/);

    const listed = listStore(storeDir, home);
    expect(listed.find((e) => e.name === "passing")?.check?.status).toBe("pass");
    expect(listed.find((e) => e.name === "failing")?.check?.exitCode).toBe(3);
    // the check ran in its own folder, not the store or the repo
    expect(pass.output).not.toContain(storeDir);
  });

  it.runIf(jailAvailable())("runs check.sh with no way to reach services on this machine", async () => {
    const { storeDir, home } = fixture();
    const server = createServer((socket) => socket.end());
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const port = (server.address() as AddressInfo).port;
    const connect = `require("net").connect(${port}, "127.0.0.1").on("connect", () => { console.log("REACHED"); process.exit(0) }).on("error", (e) => { console.log(e.code); process.exit(1) })`;
    entry(storeDir, "reaches-home", { check: `#!/bin/sh\nnode -e '${connect}'\n` });
    try {
      const check = await runStoreCheck(storeDir, home, "reaches-home");
      expect(check.output).not.toContain("REACHED");
      expect(check.status).toBe("fail");
    } finally {
      server.close();
    }
  });

  it("survives a broken state file and an empty store", () => {
    const { storeDir, home } = fixture();
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "skill-store.json"), "{ not json");
    expect(listStore(storeDir, home)).toEqual([]);
    entry(storeDir, "fresh");
    expect(listStore(storeDir, home)).toHaveLength(1);
    expect(listStore(join(storeDir, "missing"), home)).toEqual([]);
  });
});

describe("skills store API", () => {
  async function setup(auth = false) {
    const { storeDir, home } = fixture();
    entry(storeDir, "listed-skill", { description: "A listed skill.", category: "files" });
    entry(storeDir, "other-skill", { category: "git" });
    const cfg = normalizeConfig({ server: { auth: auth ? "token" : "off" }, providers: [], models: {} });
    const registry = new Registry(cfg, async () => []);
    const tasks = new TaskStore(registry, async () => "x", null);
    const authManager = auth ? new Auth(mkdtempSync(join(tmpdir(), "annex-store-auth-"))) : undefined;
    // no assistant: the store must work with the coding agent off
    const app = createApp(cfg, registry, tasks, authManager, undefined, undefined, storeDir, home);
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await app.request(path, { method, headers: { ...json, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
    };
    return { app, call, storeDir, home, authManager };
  }

  it("lists, reads, decides, installs and checks over HTTP for the owner", async () => {
    const { call, home } = await setup();
    const listed = await call("GET", "/api/store");
    expect(listed.status).toBe(200);
    expect(listed.json.entries.map((e: { name: string }) => e.name)).toEqual(["listed-skill", "other-skill"]);
    expect((await call("GET", "/api/store?status=all")).json.entries).toHaveLength(2);
    expect((await call("GET", "/api/store?status=bogus")).status).toBe(400);
    expect((await call("GET", "/api/store?q=listed")).json.entries.map((e: { name: string }) => [e.name])).toEqual([["listed-skill"]]);

    const one = await call("GET", "/api/store/listed-skill");
    expect(one.status).toBe(200);
    expect(one.json.body).toContain("Do the thing.");
    expect((await call("GET", "/api/store/ghost")).status).toBe(400);

    expect((await call("POST", "/api/store/listed-skill/decision", { approve: "yes" })).status).toBe(400);
    const decided = await call("POST", "/api/store/listed-skill/decision", { approve: true, hash: one.json.hash });
    expect(decided.status).toBe(200);
    expect(decided.json.entry.status).toBe("published");
    const installed = await call("POST", "/api/store/listed-skill/install");
    expect(installed.status).toBe(200);
    expect(readSkill(home, "listed-skill")).toContain("Do the thing.");
    const checked = await call("POST", "/api/store/other-skill/check");
    expect(checked.status).toBe(200);
    expect(checked.json.check.status).toBe(jailAvailable() ? "pass" : "error");
  });

  it("lets only the signed-in owner decide: a named token gets 403", async () => {
    const { call, authManager } = await setup(true);
    const owner = ownerToken(authManager!);
    const named = await call("POST", "/api/tokens", { name: "laptop" }, bearer(owner));
    const token = named.json.token as string;
    const { hash } = (await call("GET", "/api/store/listed-skill", undefined, bearer(owner))).json;
    expect(named.status).toBe(201);

    expect((await call("GET", "/api/store", undefined, bearer(token))).status).toBe(403);
    expect((await call("POST", "/api/store/listed-skill/decision", { approve: true }, bearer(token))).status).toBe(403);
    expect((await call("POST", "/api/store/listed-skill/install", {}, bearer(token))).status).toBe(403);
    expect((await call("POST", "/api/store/listed-skill/check", {}, bearer(token))).status).toBe(403);
    // the owner can, and the decision sticks
    expect((await call("POST", "/api/store/listed-skill/decision", { approve: true, hash }, bearer(owner))).json.entry.status).toBe("published");
    expect((await call("GET", "/api/store", undefined, bearer(owner))).json.entries[0].status).toBe("published");
  });

  it("gives the agent no way to accept anything: its tools only propose personal skills", async () => {
    const { call, home } = await setup();
    // the agent-facing knowledge tools know nothing about the store
    expect(listPending(home)).toEqual([]);
    proposeSkill(home, "agent-idea", "A personal proposal.");
    expect(listPending(home)).toHaveLength(1);
    // and there is no store decision route a token can reach without being the owner
    expect((await call("GET", "/api/store")).json.entries[0].status).toBe("request");
  });
});