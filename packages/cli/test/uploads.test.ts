import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { UsageError } from "../src/errors.js";
import type { Task } from "../src/types.js";
import { cli, settled, startCore, type Core } from "./harness.js";

const parse = (argv: string[]) => parseInvocation(argv, {}).command;

let core: Core;
let folder: string;
beforeAll(async () => {
  core = await startCore();
  folder = mkdtempSync(join(tmpdir(), "annex-cli-files-"));
  writeFileSync(join(folder, "build.log"), "error: tests failed\n");
  writeFileSync(join(folder, "notes.md"), "# Notes\n");
});
afterAll(async () => {
  await core.close();
});

const uploadsIn = (task: Task) => task.events.flatMap((e) => ((e.type === "created" || e.type === "message") && e.uploads ? e.uploads : []));

describe("--file", () => {
  it("is read for start, code and message, repeatable, and refused elsewhere", () => {
    expect(parse(["start", "why?", "--file", "a.log", "--file", "b.md"])).toEqual({ name: "start", request: "why?", watch: false, files: ["a.log", "b.md"] });
    expect(parse(["code", "fix it", "--file", "shot.png"])).toMatchObject({ name: "code", files: ["shot.png"] });
    expect(parse(["message", "abc", "see this", "--file", "now.png"])).toEqual({ name: "message", id: "abc", note: "see this", files: ["now.png"] });
    expect(() => parse(["list", "--file", "a.txt"])).toThrow(/--file does not apply to annex list/);
    expect(() => parse(["start", "x", "--file", " "])).toThrow(UsageError);
  });

  it("uploads the files with a new task, relative to the working folder", async () => {
    const r = await cli(["start", "--json", "why did the build fail?", "--file", "build.log", "--file", join(folder, "notes.md")], core.url, { cwd: folder });
    expect(r.code).toBe(0);
    const task = JSON.parse(r.out) as Task;
    expect(uploadsIn(task).map((u) => [u.name, u.kind, u.size])).toEqual([["build.log", "text", 20], ["notes.md", "text", 8]]);
    await settled(core, task.id);
  });

  it("sends files with a note, and shows them on the timeline", async () => {
    const id = core.store.create("what is tea").id;
    await settled(core, id);
    const r = await cli(["message", id, "use this", "--file", "notes.md"], core.url, { cwd: folder });
    expect(r.code).toBe(0);
    await settled(core, id);
    const shown = await cli(["show", id], core.url);
    expect(shown.out).toContain("You asked for changes: use this (with notes.md)");
  });

  it("stops with 2 and sends nothing when a file cannot be read", async () => {
    const before = core.store.list().length;
    const r = await cli(["start", "x", "--file", "missing.txt"], core.url, { cwd: folder });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/Cannot read --file missing\.txt: ENOENT/);
    expect(core.store.list()).toHaveLength(before);
  });

  it("refuses a folder or a file over the size limit before reading it, and sends nothing", async () => {
    const before = core.store.list().length;
    const folderRun = await cli(["start", "x", "--file", "."], core.url, { cwd: folder });
    expect(folderRun.code).toBe(2);
    expect(folderRun.err).toMatch(/--file \. is not a regular file/);
    writeFileSync(join(folder, "huge.log"), Buffer.alloc(4 * 1024 * 1024 + 1, 97));
    const huge = await cli(["start", "x", "--file", "huge.log"], core.url, { cwd: folder });
    expect(huge.code).toBe(2);
    expect(huge.err).toMatch(/--file huge\.log is over 4 MB/);
    expect(core.store.list()).toHaveLength(before);
  });

  it("passes on the server's refusal of a file type", async () => {
    writeFileSync(join(folder, "page.html"), "<html></html>");
    const r = await cli(["start", "x", "--file", "page.html"], core.url, { cwd: folder });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/only these file types can be uploaded/);
  });
});
