import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { commandsNeedShield, shield } from "./jail.js";
import { OWNER_ONLY_TIER } from "./owner-tools.js";
import { noteUnshielded, stopTree } from "./running.js";
import { clip, fail, ok, type Tool } from "./tools.js";

/** One MCP server the owner configured. It is started as the owner's own user, so only add servers you trust. */
export interface McpServerConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /** Skip the question before each call. Off by default: every call is put to the owner. */
  trusted?: boolean;
  tokens?: boolean;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const REQUEST_TIMEOUT_MS = 60_000;
const OUTPUT_CHARS = 8_000;

/** A small Model Context Protocol client over stdio (newline-delimited JSON-RPC). */
export class McpClient {
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buffer = "";
  private isShielded = false;
  private wasStoppedForASecret = false;
  private restarting?: Promise<void>;
  stderr = "";

  constructor(readonly config: McpServerConfig) {}

  async start(): Promise<void> {
    const env: Record<string, string> = {};
    for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "SystemRoot"]) if (process.env[key]) env[key] = process.env[key]!;
    const shielded = commandsNeedShield() ? shield(this.config.command, this.config.args ?? [], null) : null;
    const child = spawn(shielded?.file ?? this.config.command, shielded?.args ?? this.config.args ?? [], { env: { ...env, ...shielded?.env, ...this.config.env }, stdio: ["pipe", "pipe", "pipe"] });
    const failIfCurrent = (e: Error): void => {
      if (this.child === child) this.failAll(e);
    };
    this.child = child;
    this.wasStoppedForASecret = false;
    if (shielded === null) noteUnshielded(`MCP server "${this.config.name}"`, child, () => this.stopForASecret(child));
    this.isShielded = shielded !== null;
    this.buffer = "";
    child.stdout.on("data", (d: Buffer) => this.child === child && this.onData(d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (this.stderr = (this.stderr + d.toString("utf8")).slice(-2000)));
    child.stdin.on("error", () => failIfCurrent(new Error(`MCP server "${this.config.name}" closed its input. ${this.stderr.trim().slice(-300)}`)));
    child.on("error", (e) => failIfCurrent(new Error(`MCP server "${this.config.name}" could not start: ${e.message}`)));
    child.on("exit", (code) => failIfCurrent(new Error(`MCP server "${this.config.name}" exited (code ${code}). ${this.stderr.trim().slice(-300)}`)));
    child.on("close", () => shielded?.done());
    await this.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "annex", version: "0.1.0" } });
    this.notify("notifications/initialized");
  }

  private stopForASecret(child: ChildProcessWithoutNullStreams): void {
    this.wasStoppedForASecret = true;
    stopTree(child);
  }

  private async shieldOnceNeeded(): Promise<void> {
    if (!this.wasStoppedForASecret && (this.isShielded || !commandsNeedShield())) return;
    this.restarting ??= (async () => {
      this.stop();
      await this.start();
    })().finally(() => (this.restarting = undefined));
    await this.restarting;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
        if (typeof msg.id !== "number") continue;
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message ?? "MCP error"));
        else p.resolve(msg.result);
      } catch {
        /* not a JSON line: ignore */
      }
    }
  }

  private failAll(e: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(e);
      this.pending.delete(id);
    }
  }

  private notify(method: string): void {
    this.child?.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  request(method: string, params?: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (!this.child || this.child.exitCode !== null || this.child.killed || !this.child.stdin.writable) {
        return reject(new Error(`MCP server "${this.config.name}" is not running. ${this.stderr.trim().slice(-300)}`));
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP "${this.config.name}" did not answer ${method} in time`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.child?.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async tools(forTokens = false): Promise<Tool[]> {
    const listed = (await this.request("tools/list", {})) as { tools?: { name: string; description?: string; inputSchema?: Record<string, unknown> }[] };
    const server = this.config.name;
    const asks = forTokens || !this.config.trusted;
    return (listed.tools ?? []).map((t): Tool => {
      const safe = `mcp_${server}_${t.name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
      return {
        spec: { name: safe, description: `${t.description ?? t.name} (MCP server "${server}")`, parameters: t.inputSchema ?? { type: "object", properties: {} } },
        run: async (args, ctx) => {
          if (asks) {
            if (!ctx.approve) return fail(`The MCP tool ${t.name} needs an owner who can approve it, and none is connected.`);
            const yes = await ctx.approve({ command: `${server}:${t.name} ${clip(JSON.stringify(args), 200)}`, reason: `MCP server "${server}" tool "${t.name}"${forTokens ? ", for a named token" : ""}`, ...(forTokens ? { tier: OWNER_ONLY_TIER } : {}) });
            if (!yes) return fail("The owner did not approve that tool call.");
          }
          await this.shieldOnceNeeded();
          const out = (await this.request("tools/call", { name: t.name, arguments: args })) as { content?: { type: string; text?: string }[]; isError?: boolean };
          const text = (out.content ?? []).map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`)).join("\n");
          return (out.isError ? fail : ok)(clip(text || "(no output)", OUTPUT_CHARS));
        },
      };
    });
  }

  stop(): void {
    this.child?.kill();
    this.failAll(new Error("MCP client stopped"));
  }
}

/** Starts every configured server and returns their tools. A server that fails to start is reported, not fatal. */
export async function startMcp(configs: McpServerConfig[], report: (line: string) => void): Promise<{ tools: Tool[]; tokenTools: Tool[]; stop: () => void }> {
  const clients: McpClient[] = [];
  const tools: Tool[] = [];
  const tokenTools: Tool[] = [];
  for (const cfg of configs) {
    const client = new McpClient(cfg);
    try {
      await client.start();
      const t = await client.tools();
      const forTokens = cfg.tokens === true ? await client.tools(true) : [];
      clients.push(client);
      tools.push(...t);
      tokenTools.push(...forTokens);
      report(`mcp ${cfg.name}: ${t.length} tools`);
    } catch (e) {
      client.stop();
      report(`mcp ${cfg.name}: not available (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return { tools, tokenTools, stop: () => clients.forEach((c) => c.stop()) };
}
