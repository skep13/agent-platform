import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeTurn, harnessModels, marinaTurn, transcript } from "../src/harnesses.js";
import type { ProviderConfig } from "../src/config.js";

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

function fakeBridge(lines: object[], seen: { auth?: string; body?: string } = {}): Promise<string> {
  server = createServer((req, res) => {
    seen.auth = req.headers.authorization;
    if (req.url === "/health") return res.end("{}");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.body = body;
      res.setHeader("content-type", "application/x-ndjson");
      res.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    });
  });
  return new Promise((ok) => server!.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`)));
}

const base = { history: [], cwd: tmpdir(), plan: false, onStep: () => {} };

describe("Marina harness", () => {
  it("lists her one model, sends the message without voice and joins her sentences", async () => {
    const dir = mkdtempSync(join(tmpdir(), "marina-"));
    writeFileSync(join(dir, "token"), "secret\n");
    const seen: { auth?: string; body?: string } = {};
    const url = await fakeBridge(
      [{ type: "start" }, { type: "chunk", reply: "Hey." }, { type: "activity", text: "looking it up", where: "lab3" }, { type: "chunk", reply: "All good." }, { type: "done" }],
      seen,
    );
    const p: ProviderConfig = { id: "marina", baseUrl: url, apiKeyFile: join(dir, "token"), harness: "marina" };
    expect(await harnessModels(p)).toEqual(["marina"]);
    const texts: string[] = [];
    const steps: string[] = [];
    const r = await marinaTurn({ ...base, provider: p, model: "marina", text: "hi", signal: new AbortController().signal, onText: (t) => texts.push(t), onStep: (c) => steps.push(c) });
    expect(r.reply).toBe("Hey. All good.");
    expect(texts.join("")).toBe("Hey. All good.");
    expect(steps).toEqual(["looking it up"]);
    expect(seen.auth).toBe("Bearer secret");
    expect(JSON.parse(seen.body!)).toEqual({ text: "hi", speak: false });
  });

  it("turns her error event into an error", async () => {
    const url = await fakeBridge([{ type: "error", message: "lab3 is asleep" }]);
    await expect(marinaTurn({ ...base, provider: { id: "m", baseUrl: url, harness: "marina" }, model: "marina", text: "hi", signal: new AbortController().signal, onText: () => {} })).rejects.toThrow("lab3 is asleep");
  });
});

describe("Claude harness", () => {
  function fakeClaude(script: string): string {
    const dir = mkdtempSync(join(tmpdir(), "claude-"));
    const file = join(dir, "claude");
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
    return file;
  }

  it("streams text, shows tool steps, keeps the session and passes the model and plan mode", async () => {
    const args = join(mkdtempSync(join(tmpdir(), "args-")), "args");
    const events = [
      { type: "system", session_id: "s1" },
      { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "a.txt" }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "One file." }] } },
      { type: "result", is_error: false, session_id: "s1" },
    ];
    const cmd = fakeClaude(`printf '%s\\n' "$@" > ${args}\ncat <<'EOF'\n${events.map((e) => JSON.stringify(e)).join("\n")}\nEOF`);
    const steps: [string, boolean, string][] = [];
    const r = await claudeTurn({ ...base, plan: true, provider: { id: "claude", baseUrl: `cli:${cmd}`, harness: "claude" }, model: "haiku", text: "what is here?", signal: new AbortController().signal, onText: () => {}, onStep: (c, ok, o) => steps.push([c, ok, o]) });
    expect(r).toEqual({ reply: "One file.", resume: "s1" });
    expect(steps).toEqual([["Bash(ls)", true, "a.txt"]]);
    const { readFileSync } = await import("node:fs");
    const given = readFileSync(args, "utf8").split("\n");
    expect(given).toContain("haiku");
    expect(given).toContain("plan");
    expect(given).not.toContain("--resume");
  });

  it("gives Claude the earlier conversation when it joins part way, and resumes after", async () => {
    const args = join(mkdtempSync(join(tmpdir(), "args-")), "args");
    const cmd = fakeClaude(`printf '%s\\n' "$@" > ${args}\necho '{"type":"assistant","session_id":"s2","message":{"content":[{"type":"text","text":"ok"}]}}'`);
    const history = [{ role: "user" as const, content: "17*23?" }, { role: "assistant" as const, content: "391" }];
    await claudeTurn({ ...base, history, provider: { id: "c", baseUrl: `cli:${cmd}`, harness: "claude" }, model: "sonnet", text: "and?", signal: new AbortController().signal, onText: () => {} });
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(args, "utf8")).toContain("User: 17*23?\n\nAssistant: 391");
    await claudeTurn({ ...base, history, resume: "s2", provider: { id: "c", baseUrl: `cli:${cmd}`, harness: "claude" }, model: "sonnet", text: "again", signal: new AbortController().signal, onText: () => {} });
    const second = readFileSync(args, "utf8").split("\n");
    expect(second).toContain("--resume");
    expect(second).toContain("again");
  });

  it("reports a failed run", async () => {
    const cmd = fakeClaude(`echo '{"type":"result","is_error":true,"result":"Not signed in"}'`);
    await expect(claudeTurn({ ...base, provider: { id: "c", baseUrl: `cli:${cmd}`, harness: "claude" }, model: "opus", text: "hi", signal: new AbortController().signal, onText: () => {} })).rejects.toThrow("Not signed in");
  });

  it("keeps the transcript to the last part when it is long", () => {
    const long = transcript([{ role: "user", content: "x".repeat(50) }], 20);
    expect(long.startsWith("…")).toBe(true);
    expect(long.length).toBe(21);
  });
});
