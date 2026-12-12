import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { findOnPath } from "./delegates.js";
import type { ProviderConfig } from "./config.js";
import type { AgentMessage } from "./llm.js";

/**
 * Harnesses other than Annex's own agent loop. The model picker chooses one per chat:
 *
 * - "agent"  (default) Annex's loop over an OpenAI-compatible model: tools, knowledge, no persona.
 * - "marina" Marina's bridge. She answers with her own persona, memory and history; Annex only
 *            passes the message on and shows what she says.
 * - "claude" Claude Code, signed in with the owner's own subscription, run in the chat's folder.
 */
export type Harness = "agent" | "marina" | "claude";

export const CLAUDE_MODELS = ["sonnet", "opus", "haiku"];

export function harnessOf(p: ProviderConfig): Harness {
  return p.harness ?? "agent";
}

function token(p: ProviderConfig): string | undefined {
  if (p.apiKeyEnv && process.env[p.apiKeyEnv]) return process.env[p.apiKeyEnv];
  if (p.apiKeyFile) {
    try {
      return readFileSync(p.apiKeyFile, "utf8").trim() || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function auth(p: ProviderConfig): Record<string, string> {
  const t = token(p);
  return t ? { authorization: `Bearer ${t}` } : {};
}

/** The models a non-agent harness offers, or null for an agent provider (listed over /v1/models). */
export async function harnessModels(p: ProviderConfig, timeoutMs = 5000): Promise<string[] | null> {
  switch (harnessOf(p)) {
    case "marina": {
      const res = await fetch(`${p.baseUrl}/health`, { headers: auth(p), signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ["marina"];
    }
    case "claude":
      if (!findOnPath(p.baseUrl.replace(/^cli:/, "") || "claude")) throw new Error("Claude Code is not installed");
      return CLAUDE_MODELS;
    default:
      return null;
  }
}

export interface HarnessTurn {
  provider: ProviderConfig;
  model: string;
  text: string;
  /** The conversation so far, for a harness that joins a chat part way through. */
  history: AgentMessage[];
  cwd: string;
  plan: boolean;
  signal: AbortSignal;
  /** Claude Code's own session, so it keeps its context between turns. */
  resume?: string;
  onText: (delta: string) => void;
  onStep: (call: string, ok: boolean, output: string) => void;
}

export interface HarnessResult {
  reply: string;
  resume?: string;
}

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield line;
    }
  }
  if (buf.trim()) yield buf.trim();
}

/** Marina, through her bridge's /chat/stream, text only (no voice). */
export async function marinaTurn(t: HarnessTurn): Promise<HarnessResult> {
  const res = await fetch(`${t.provider.baseUrl}/chat/stream`, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth(t.provider) },
    body: JSON.stringify({ text: t.text, speak: false }),
    signal: t.signal,
  });
  if (!res.ok || !res.body) throw new Error(`Marina's bridge answered HTTP ${res.status}`);
  let reply = "";
  for await (const line of lines(res.body)) {
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === "chunk" && typeof e.reply === "string" && e.reply) {
      const piece = (reply ? " " : "") + e.reply;
      reply += piece;
      t.onText(piece);
    } else if (e.type === "activity" && typeof e.text === "string") {
      t.onStep(e.text, true, typeof e.where === "string" ? e.where : "");
    } else if (e.type === "error") {
      throw new Error(String(e.message ?? "Marina could not answer."));
    }
  }
  return { reply };
}

/** The earlier conversation as plain text, for Claude when it joins a chat that started elsewhere. */
export function transcript(history: AgentMessage[], maxChars = 30_000): string {
  const parts: string[] = [];
  for (const m of history) {
    if (m.role === "user" && typeof m.content === "string") parts.push(`User: ${m.content}`);
    else if (m.role === "assistant" && typeof m.content === "string" && m.content) parts.push(`Assistant: ${m.content}`);
  }
  let s = parts.join("\n\n");
  if (s.length > maxChars) s = `…${s.slice(-maxChars)}`;
  return s;
}

const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "SHELL", "TERM", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"];

function toolLine(name: string, input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>;
  const arg = o.command ?? o.file_path ?? o.path ?? o.pattern ?? o.url ?? o.query ?? o.description;
  return arg ? `${name}(${String(arg).slice(0, 200)})` : name;
}

/** Claude Code in print mode, streaming JSON, with the owner's own sign-in. Our keys are not passed. */
export function claudeTurn(t: HarnessTurn): Promise<HarnessResult> {
  const command = t.provider.baseUrl.replace(/^cli:/, "") || "claude";
  const first = !t.resume && t.history.length ? `Earlier in this conversation (with another model):\n\n${transcript(t.history)}\n\n---\n\n${t.text}` : t.text;
  const args = ["-p", first, "--output-format", "stream-json", "--verbose", "--model", t.model, "--permission-mode", t.plan ? "plan" : "acceptEdits"];
  if (t.resume) args.push("--resume", t.resume);
  const env: Record<string, string> = {};
  for (const k of PASS_ENV) if (process.env[k]) env[k] = process.env[k]!;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: t.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const onAbort = () => child.kill("SIGTERM");
    t.signal.addEventListener("abort", onAbort, { once: true });
    let buf = "";
    let err = "";
    let reply = "";
    let resume = t.resume;
    let failed: string | null = null;
    const calls = new Map<string, string>();
    const handle = (line: string) => {
      let e: any;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (e.session_id) resume = e.session_id;
      if (e.type === "assistant") {
        for (const c of e.message?.content ?? []) {
          if (c.type === "text" && c.text) {
            const piece = (reply ? "\n\n" : "") + c.text;
            reply += piece;
            t.onText(piece);
          } else if (c.type === "tool_use") {
            calls.set(c.id, toolLine(c.name, c.input));
          }
        }
      } else if (e.type === "user") {
        for (const c of e.message?.content ?? []) {
          if (c.type !== "tool_result") continue;
          const out = Array.isArray(c.content) ? c.content.map((x: any) => x.text ?? "").join("") : String(c.content ?? "");
          t.onStep(calls.get(c.tool_use_id) ?? "tool", !c.is_error, out);
        }
      } else if (e.type === "result" && e.is_error) {
        failed = String(e.result ?? e.subtype ?? "Claude Code failed.");
      }
    };
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) handle(line);
      }
    });
    child.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    child.on("error", (e) => reject(new Error(`Could not start Claude Code: ${e.message}`)));
    child.on("close", (code) => {
      t.signal.removeEventListener("abort", onAbort);
      if (buf.trim()) handle(buf.trim());
      if (t.signal.aborted) return reject(new Error("Stopped."));
      if (failed) return reject(new Error(failed));
      if (code !== 0 && !reply) return reject(new Error(err.trim().split("\n").pop() || `Claude Code exited with ${code}`));
      resolve({ reply, resume });
    });
  });
}
