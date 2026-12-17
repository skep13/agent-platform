import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { UsageError } from "../src/errors.js";
import { cli, settled, startCore, type Core } from "./harness.js";

const parse = (argv: string[]) => parseInvocation(argv, {}).command;

let core: Core;
beforeAll(async () => {
  core = await startCore({ auth: true, projects: true });
});
afterAll(async () => {
  await core.close();
});

const asOwner = (args: string[]) => cli(args, core.url, { env: { ANNEX_TOKEN: core.token! } });
const asToken = (token: string, args: string[]) => cli(args, core.url, { env: { ANNEX_TOKEN: token } });
const idOf = (text: string) => /Started task ([0-9a-f-]{36})/.exec(text)![1]!;

describe("annex project arguments", () => {
  it("reads every project command", () => {
    expect(parse(["project"])).toEqual({ name: "projectList" });
    expect(parse(["project", "new", "site", "--name", "Web site", "--repo", "web", "--data", "no-training"])).toEqual({ name: "projectNew", id: "site", settings: { name: "Web site", repo: "web", data: "no-training" } });
    expect(parse(["project", "set", "site", "--repo", "", "--data", "install"])).toEqual({ name: "projectSet", id: "site", settings: { repo: null, data: null } });
    expect(parse(["project", "rule", "site", "apply", "owner"])).toEqual({ name: "projectRule", id: "site", action: "apply", who: "owner" });
    expect(parse(["project", "grant", "site", "phone"])).toEqual({ name: "projectGrant", id: "site", tokenName: "phone" });
    expect(parse(["project", "revoke", "site", "phone"])).toEqual({ name: "projectRevoke", id: "site", tokenName: "phone" });
    expect(parse(["project", "show", "site"])).toEqual({ name: "projectShow", id: "site" });
    expect(parse(["project", "remove", "site"])).toEqual({ name: "projectRemove", id: "site" });
    expect(parse(["start", "hi", "--project", "site"])).toMatchObject({ name: "start", project: "site" });
    expect(parse(["list", "--project", "site"])).toEqual({ name: "list", project: "site" });
  });

  it("refuses unknown actions, levels and misplaced flags", () => {
    expect(() => parse(["project", "rule", "site", "deploy", "owner"])).toThrow(UsageError);
    expect(() => parse(["project", "rule", "site", "apply", "anyone"])).toThrow(UsageError);
    expect(() => parse(["project", "new", "site", "--data", "public"])).toThrow(/--data must be/);
    expect(() => parse(["project", "new", "site", "--data", "install"])).toThrow(/--data must be/);
    expect(() => parse(["project", "set", "site"])).toThrow(/needs --name, --repo or --data/);
    expect(() => parse(["project", "show", "site", "--data", "allow"])).toThrow(/--data does not apply/);
    expect(() => parse(["approve", "x", "--project", "site"])).toThrow(/--project does not apply/);
    expect(() => parse(["start", "hi", "--name", "x"])).toThrow(/--name does not apply/);
  });
});

describe("annex project against a core", () => {
  it("makes, shows, changes, grants and removes a project, and starts work in it", async () => {
    expect((await asOwner(["project"])).out).toContain("No projects");
    const made = await asOwner(["project", "new", "site", "--name", "Web site"]);
    expect(made.code).toBe(0);
    expect(made.out).toContain('Made project "site"');
    expect(made.out).toContain("Data level: the install's");
    expect((await asOwner(["project", "rule", "site", "apply", "owner"])).out).toContain("apply owner only");
    const token = JSON.parse((await asOwner(["token", "new", "phone", "--json"])).out).token as string;
    expect((await asOwner(["project", "grant", "site", "phone"])).out).toContain('Token "phone" may now see and use project "site"');
    const shown = await asOwner(["project", "show", "site"]);
    expect(shown.out).toContain("Granted tokens: phone");
    expect((await asToken(token, ["project"])).out).toContain("site");
    const started = await asToken(token, ["start", "hello", "--project", "site"]);
    expect(started.code).toBe(0);
    const id = idOf(started.out);
    await settled(core, id);
    expect(core.store.get(id)!).toMatchObject({ status: "awaiting_approval", options: { project: "site" } });
    expect((await asOwner(["list", "--project", "site"])).out).toContain(id.slice(0, 8));
    const refused = await asToken(token, ["approve", id.slice(0, 8)]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("only the owner token can apply or approve");
    const busy = await asOwner(["project", "remove", "site"]);
    expect(busy.code).toBe(1);
    expect(busy.err).toContain("unfinished task");
    expect((await asOwner(["reject", id.slice(0, 8)])).code).toBe(0);
    expect((await asOwner(["project", "revoke", "site", "phone"])).code).toBe(0);
    expect((await asOwner(["project", "set", "site", "--data", "no-training"])).out).toContain("Data level: no-training");
    expect((await asOwner(["project", "set", "site", "--data", "install"])).out).toContain("Data level: the install's");
    const gone = await asOwner(["project", "remove", "site"]);
    expect(gone.code).toBe(0);
    expect(gone.out).toContain('Removed project "site"');
  });

  it("keeps a token without a grant away from the project", async () => {
    await asOwner(["project", "new", "private"]);
    const token = JSON.parse((await asOwner(["token", "new", "guest", "--json"])).out).token as string;
    const refused = await asToken(token, ["start", "hello", "--project", "private"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('no project called "private" that this token may use');
    expect((await asToken(token, ["project"])).out).toContain("No projects");
    const shown = await asToken(token, ["project", "show", "private"]);
    expect(shown.code).toBe(1);
    expect(shown.err).toContain("404");
  });
});
