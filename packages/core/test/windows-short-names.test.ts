import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AnnexNetwork, type Fetch } from "../src/annex-network.js";
import { annexTools } from "../src/annex-tools.js";
import { checkFolder } from "../src/chat-service.js";
import { DEFAULT_COMMAND_POLICY, resolveInside } from "../src/tools.js";
import { shortNameOf } from "./short-name.js";

const base = mkdtempSync(join(tmpdir(), "annex-short-"));
const home = join(base, "somebody with a long name");
const project = join(home, "projects", "app");
for (const folder of [join(home, ".ssh"), join(project, ".git")]) mkdirSync(folder, { recursive: true });
writeFileSync(join(project, ".env"), "KEY=made-up");
const hasShortNames = shortNameOf(join(home, ".ssh")).includes("~");
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe.skipIf(!hasShortNames)("the short names Windows gives long ones", () => {
  it("do not lead a file tool into .git", () => {
    const git = shortNameOf(join(project, ".git"));
    for (const path of [git, `${git}/config`, `${git.toLowerCase()}/hooks/pre-commit`]) expect(() => resolveInside(project, path), path).toThrow(/\.git/);
  });

  it("do not open a hidden folder or the home folder for a chat", () => {
    const shortHome = join(base, shortNameOf(home));
    expect(() => checkFolder(join(home, shortNameOf(join(home, ".ssh"))), home)).toThrow(/Hidden/);
    expect(() => checkFolder(shortHome, home)).toThrow(/too wide/);
    expect(() => checkFolder(home, shortHome)).toThrow(/too wide/);
    expect(() => checkFolder(dirname(home), shortHome)).toThrow(/too wide/);
    expect(() => checkFolder(project, shortHome)).not.toThrow();
  });

  it("do not send a hidden file to Annex", async () => {
    const asked: unknown[] = [];
    const hub: Fetch = async () => Response.json({ name: "oriel~ada", owner: "ada", email_ok: true, sandbox: true, desktop: true });
    const network = new AnnexNetwork(join(base, "annex"), { ANNEX_HUB_URL: "https://hub.test" }, hub);
    await network.link(`ar_${"k".repeat(40)}`);
    const sandbox = annexTools(network, 1).find((tool) => tool.spec.name === "annex_sandbox")!;
    const context = { root: project, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1000, approve: async (question: unknown) => (asked.push(question), false) };
    const result = await sandbox.run({ files: [shortNameOf(join(project, ".env"))] }, context);
    expect(result).toMatchObject({ ok: false, output: expect.stringContaining("hidden files are never sent") });
    expect(asked).toEqual([]);
  });
});
