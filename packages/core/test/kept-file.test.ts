import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isRecord, readKept, writeKept } from "../src/kept-file.js";
import { ProviderBook } from "../src/providers.js";
import { Scheduler } from "../src/schedules.js";

const folder = () => mkdtempSync(join(tmpdir(), "annex-kept-"));
beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => void vi.restoreAllMocks());

it("keeps a damaged list of scheduled jobs when a new job is added", () => {
  const home = folder();
  const jobs = new Scheduler(home, async () => ({ chat: "c" }));
  jobs.add({ name: "Morning", prompt: "news", every: "daily", time: "08:00" });
  const file = join(home, "schedules.json");
  const cut = readFileSync(file, "utf8").slice(0, 60); // as a full disk or a power cut leaves it
  writeFileSync(file, cut);
  jobs.add({ name: "Evening", prompt: "news", every: "daily", time: "18:00" });
  expect(jobs.list().map((s) => s.name)).toEqual(["Evening"]);
  expect(readFileSync(`${file}.unreadable`, "utf8")).toBe(cut);
  writeFileSync(file, "null");
  expect(jobs.list()).toEqual([]);
  expect(readdirSync(home).filter((f) => f.includes("unreadable"))).toHaveLength(2);
});

it("keeps a providers file with a typing mistake in it", () => {
  const home = folder();
  writeFileSync(join(home, "providers.json"), '{ "providers": [ {"id":"mine",} ] }');
  new ProviderBook(home).add({ id: "other", baseUrl: "http://127.0.0.1:1/v1" });
  expect(readFileSync(join(home, "providers.json.unreadable"), "utf8")).toContain('"mine"');
});

it("leaves no half file or temporary file behind, and writes through a link", () => {
  const home = folder();
  const real = join(home, "real.json");
  const link = join(home, "link.json");
  writeFileSync(real, "{}");
  if (process.platform !== "win32") symlinkSync(real, link);
  writeKept(process.platform === "win32" ? real : link, '{"a":1}');
  expect(readKept(real, {}, isRecord)).toEqual({ a: 1 });
  if (process.platform !== "win32") expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(readdirSync(home).filter((f) => f.endsWith(".tmp"))).toEqual([]);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("never replaces a file it may not read", () => {
  const file = join(folder(), "a.json");
  writeFileSync(file, '{"a":1}');
  chmodSync(file, 0);
  expect(readKept(file, {}, isRecord)).toEqual({});
  expect(() => writeKept(file, "{}")).toThrow();
  chmodSync(file, 0o600);
  expect(readFileSync(file, "utf8")).toBe('{"a":1}');
  expect(existsSync(`${file}.unreadable`)).toBe(false);
});
