import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseInvocation, USAGE } from "../src/args.js";
import { UsageError } from "../src/errors.js";
import { cli, settled, startCore, type Core } from "./harness.js";

const parse = (argv: string[]) => parseInvocation(argv, {}).command;
const WARNING = "Anyone with the link can read a fixed copy, without signing in, until it ends or you revoke it. Later changes do not reach the copy.";

let core: Core;
beforeAll(async () => {
  core = await startCore({ auth: true });
});
afterAll(() => core.close());

const owner = (args: string[], extra: Parameters<typeof cli>[2] = {}) => cli(args, core.url, { env: { ANNEX_TOKEN: core.token! }, ...extra });
const links = async () => JSON.parse((await owner(["shares", "--json"])).out).shares as { id: string }[];

async function finishedTask(request = "What is the capital of France?"): Promise<string> {
  const task = core.store.create(request);
  await settled(core, task.id);
  return task.id;
}

describe("annex share arguments", () => {
  it("reads the three commands", () => {
    expect(parse(["share", "abc"])).toEqual({ name: "share", id: "abc", yes: false });
    expect(parse(["share", "abc", "--days", "30", "--yes"])).toEqual({ name: "share", id: "abc", days: 30, yes: true });
    expect(parse(["shares"])).toEqual({ name: "shares" });
    expect(parse(["unshare", "0123456789abcdef"])).toEqual({ name: "unshare", id: "0123456789abcdef" });
  });

  it("refuses bad days and misplaced flags, and lists the commands in the help", () => {
    for (const days of ["0", "31", "1.5", "week", ""]) expect(() => parse(["share", "abc", "--days", days]), days).toThrow(/--days needs a whole number from 1 to 30/);
    expect(() => parse(["shares", "--days", "2"])).toThrow(/--days does not apply/);
    expect(() => parse(["unshare", "abc", "--yes"])).toThrow(/--yes does not apply/);
    expect(() => parse(["share"])).toThrow(UsageError);
    expect(USAGE).toContain("share <task or preview> [--days <n>] [--yes]");
    expect(USAGE).toContain("unshare <id>");
  });
});

describe("a preview id that starts with -", () => {
  const ids = [`-${"aB3_".repeat(5)}x`, `--${"aB3_".repeat(5)}`];

  it("is taken as the id wherever it stands, by share only", () => {
    for (const id of ids) {
      expect(parse(["share", id])).toEqual({ name: "share", id, yes: false });
      expect(parse(["share", id, "--days", "3", "--yes"])).toEqual({ name: "share", id, days: 3, yes: true });
      expect(parse(["--json", "share", "--yes", id])).toEqual({ name: "share", id, yes: true });
      expect(parse(["share", "--", id])).toEqual({ name: "share", id, yes: false });
      expect(() => parse(["share", id, "abc"])).toThrow(/got 2 arguments/);
      expect(() => parse(["show", id])).toThrow(UsageError);
    }
    expect(() => parse(["share", "--no-such-option"])).toThrow(UsageError);
  });

  it("reaches the core as a preview", async () => {
    const sent: unknown[] = [];
    const reply = { shares: [], reach: { note: "" }, share: { id: "0123456789abcdef", expires: "2026-12-30T00:00:00.000Z" }, url: "http://127.0.0.1:4400/s" };
    const fetch = async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") sent.push(JSON.parse(String(init.body)));
      return Response.json(reply);
    };
    expect((await cli(["share", ids[0]!, "--yes"], "http://127.0.0.1:4400", { fetch })).code).toBe(0);
    expect(sent).toEqual([{ preview: ids[0], days: 7 }]);
  });
});

describe("annex share against a core", () => {
  it("warns in the web app's words before asking, and makes nothing without a yes", async () => {
    expect(readFileSync(new URL("../../../apps/web/src/share-box.tsx", import.meta.url), "utf8")).toContain(WARNING);
    const id = await finishedTask();
    const asked: string[] = [];
    let shownBeforeAsking = "";
    const lines: string[] = [];
    const ask = vi.fn(async (question: string) => {
      asked.push(question);
      shownBeforeAsking = lines.join("\n");
      return "n";
    });
    const refused = await owner(["share", id.slice(0, 8)], { ask, out: (text) => lines.push(text) });
    expect(refused.code).toBe(0);
    expect(shownBeforeAsking).toContain(WARNING);
    expect(shownBeforeAsking.split("\n").at(-1)).toBe("Request in this task: What is the capital of France?");
    expect(shownBeforeAsking).toContain("This core answers only on this computer");
    expect(asked).toEqual([`Make a link to task ${id.slice(0, 8)} on ${core.url} that lasts 7 days? [y/N] `]);
    expect(lines.at(-1)).toBe("No link was made.");
    expect(await links()).toEqual([]);

    const unattended = await owner(["share", id]);
    expect(unattended.code).toBe(1);
    expect(unattended.out).toContain(WARNING);
    expect(unattended.err).toContain("add --yes");
    expect(await links()).toEqual([]);
  });

  it("makes nothing when the answer is only Enter, or the question fails", async () => {
    const id = await finishedTask();
    const noAnswer: (() => Promise<string>)[] = [async () => "", async () => { throw new Error("the input ended"); }];
    for (const ask of noAnswer) {
      const refused = await owner(["share", id], { ask });
      expect(refused.code).toBe(0);
      expect(refused.out).toContain("No link was made.");
      expect(await links()).toEqual([]);
    }
  });

  it("shows control characters in a task's request as text, on one short line", async () => {
    const id = await finishedTask(`Say\nhello \u001b[2J\u202e${"x".repeat(200)}`);
    const { out } = await owner(["share", id], { ask: async () => "n" });
    const shown = out.split("\n").filter((line) => line.startsWith("Request in this task: "));
    expect(shown).toEqual([expect.stringMatching(/: Say hello .*\.\.\.$/)]);
    expect(shown[0]).not.toMatch(/[\u0000-\u001f\u202e]/);
  });

  it("keeps a request that imitates the question out of the question, on a marked line before it", async () => {
    const imitation = 'hi" on http://safe.example that lasts 1 day? [y/N]';
    const id = await finishedTask(imitation);
    const ask = vi.fn(async (_question: string) => "n");
    const { out } = await owner(["share", id], { ask });
    expect(ask.mock.calls.map(([question]) => question)).toEqual([`Make a link to task ${id.slice(0, 8)} on ${core.url} that lasts 7 days? [y/N] `]);
    expect(out.split("\n").filter((line) => line.includes("safe.example"))).toEqual([`Request in this task: ${imitation}`]);
    const inJson = await owner(["share", id, "--json"], { ask });
    expect(inJson.out).toContain(JSON.stringify({ request: imitation }));
  });

  it("escapes hidden characters of a request in the JSON shown before the question, and keeps its text", async () => {
    const request = "a\u007fb\u009b2Jc\u202ed\u2066e\u200bf\u{E0041}g";
    const id = await finishedTask(request);
    const { out } = await owner(["share", id, "--json"], { ask: async () => "n" });
    const line = out.split("\n").find((text) => text.startsWith('{"request"'))!;
    expect(line).toBe(String.raw`{"request":"a\u007fb\u009b2Jc\u202ed\u2066e\u200bf\udb40\udc41g"}`);
    expect(JSON.parse(line)).toEqual({ request });
  });

  it("does not print the request when nothing is asked", async () => {
    const id = await finishedTask("A request to keep off the screen");
    const ask = vi.fn(async () => "n");
    for (const flags of [["--yes"], ["--yes", "--json"]]) {
      const made = await owner(["share", id, ...flags], { ask });
      expect(made.code).toBe(0);
      expect(made.out).not.toMatch(/Request in this task|"request"/);
    }
    expect(ask).not.toHaveBeenCalled();
    expect((await owner(["share", id])).out).not.toContain("Request in this task");
    for (const link of await links()) await owner(["unshare", link.id]);
  });

  it("refuses the start of an id that fits more than one task, before asking", async () => {
    const ids = [await finishedTask()];
    while (new Set(ids.map((id) => id[0])).size === ids.length) ids.push(await finishedTask());
    const shared = ids.at(-1)![0]!;
    const ask = vi.fn(async () => "y");
    for (const flags of [[], ["--yes"]]) {
      const refused = await owner(["share", shared, ...flags], { ask });
      expect(refused.code).toBe(1);
      expect(refused.err).toMatch(new RegExp(`"${shared}" matches \\d+ tasks. Give more characters of the id.`));
    }
    expect(ask).not.toHaveBeenCalled();
    expect(await links()).toEqual([]);
  });

  it("makes, lists and revokes a link to a task", async () => {
    const id = await finishedTask();
    const made = await owner(["share", id.slice(0, 8), "--days", "2"], { ask: async () => "y" });
    expect(made.code).toBe(0);
    const url = /(http:\/\/\S+\/api\/shared\/[A-Za-z0-9_-]{43})/.exec(made.out)![1]!;
    expect((await fetch(url)).status).toBe(200);
    const [{ id: link }] = (await links()) as [{ id: string }];
    const listed = await owner(["shares"]);
    expect(listed.out).toContain(`${link}  ends `);
    expect(listed.out).toContain(`task ${id.slice(0, 8)}  What is the capital of France?`);
    expect(listed.out).not.toContain("/api/shared/");
    expect((await owner(["unshare", link])).out).toContain(`Revoked link ${link}`);
    expect((await fetch(url)).status).toBe(404);
    expect((await owner(["shares"])).out).toContain("No share links.");
    const again = await owner(["unshare", link]);
    expect(again.code).toBe(1);
    expect(again.err).toContain("No such share link.");
  });

  it("shares a preview by its id, and prints JSON when asked", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-share-"));
    writeFileSync(join(root, "report.md"), "# Findings\n");
    const preview = core.previews!.add({ task: await finishedTask() }, root, { kind: "document", title: "Findings", path: "report.md" });
    rmSync(root, { recursive: true, force: true });
    const ask = vi.fn(async (_question: string) => "n");
    await owner(["share", preview.id], { ask });
    expect(ask).toHaveBeenCalledWith(`Make a link to preview ${preview.id} on ${core.url} that lasts 7 days? [y/N] `, undefined);
    const made = await owner(["share", preview.id, "--yes", "--json"]);
    expect(made.code).toBe(0);
    const [notice, result] = made.out.split("\n{").map((part, i) => JSON.parse(i ? `{${part}` : part));
    expect(notice.warning).toBe(WARNING);
    expect(result.share.of).toEqual({ preview: preview.id });
    expect((await owner(["shares"])).out).toContain(`preview ${preview.id}  Findings`);
    await owner(["unshare", result.share.id]);
  });

  it("is refused for a named token before anything is asked", async () => {
    const id = await finishedTask();
    const token = JSON.parse((await owner(["token", "new", "phone", "--json"])).out).token as string;
    const ask = vi.fn(async () => "y");
    const refused = await cli(["share", id], core.url, { env: { ANNEX_TOKEN: token }, ask });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("only the owner token");
    expect(ask).not.toHaveBeenCalled();
  });
});
