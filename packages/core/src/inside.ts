import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { loadMcpConfig } from "./chat.js";
import type { ProviderConfig } from "./config.js";
import { FILES } from "./instructions.js";
import { aboutOwnerPrompt, knowledgePrompt } from "./knowledge.js";
import { ownerOnly } from "./ops-routes.js";
import type { RouteMount } from "./server.js";
import { youPrompt } from "./you.js";

const TEXT_CHARS = 40_000;
const SECRET_FILE = /(token|key|secret|password|signin|\.env$)/i;

export interface Inside {
  /** Exactly what a new chat of the owner's is told, whichever model answers. */
  told: string;
  servers: { id: string; address: string; key: "saved" | "missing" | "none"; models?: string[] }[];
  projects: { name: string; path: string; instructions: Written[] }[];
  /** Files that Claude and ChatGPT read by themselves in every chat, wherever they are used on this computer. */
  accounts: Written[];
  connectors: { name: string; command: string; asks: boolean; tools: string[] }[];
  /** Names and dates only. Nothing here ever sends what is in them. */
  keys: { name: string; saved: string }[];
  machines: string[];
  home: string;
  settings: string;
}

interface Written {
  name: string;
  path: string;
  text: string;
}

function written(path: string): Written[] {
  try {
    const text = readFileSync(path, "utf8").trim();
    return text ? [{ name: basename(path), path, text: text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS)}\n…` : text }] : [];
  } catch {
    return [];
  }
}

function keysIn(home: string): Inside["keys"] {
  return readdirSync(home, { withFileTypes: true })
    .filter((f) => f.isFile() && SECRET_FILE.test(f.name))
    .map((f) => ({ name: f.name, saved: statSync(join(home, f.name)).mtime.toISOString() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The names in ~/.ssh/config that stand for one machine, not a pattern. */
export function sshNames(config: string): string[] {
  const names = config.split("\n").flatMap((line) => /^\s*host[\s=]+(.+)$/i.exec(line)?.[1]?.split("#")[0]!.trim().split(/\s+/) ?? []);
  return [...new Set(names.filter((name) => !/[*?!]/.test(name)))];
}

function keyOf(provider: ProviderConfig): "saved" | "missing" | "none" {
  if (provider.apiKeyEnv) return process.env[provider.apiKeyEnv] ? "saved" : "missing";
  if (provider.apiKeyFile) return existsSync(provider.apiKeyFile) ? "saved" : "missing";
  return "none";
}

/** An address can carry a sign-in before its host, or a key after it. */
function shown(address: string): string {
  try {
    const url = new URL(address);
    return `${url.origin}${url.pathname}`.replace(/\/$/, "");
  } catch {
    return "";
  }
}

export interface InsideOptions {
  home: string;
  settings: string;
  providers: ProviderConfig[];
  repos: () => { name: string; path: string }[];
  toolNames: () => string[];
  user?: string;
}

export function inside({ home, settings, providers, repos, toolNames, user = homedir() }: InsideOptions): Inside {
  const tools = toolNames();
  return {
    told: [youPrompt(home), aboutOwnerPrompt(home), knowledgePrompt(home)].filter(Boolean).join("\n\n"),
    servers: providers.map((p) => ({ id: p.id, address: shown(p.baseUrl), key: keyOf(p), ...(p.include ? { models: p.include } : {}) })),
    projects: repos().map(({ name, path }) => ({ name, path, instructions: FILES.flatMap((file) => written(join(path, file))) })),
    accounts: [join(user, ".claude", "CLAUDE.md"), join(user, ".codex", "AGENTS.md")].flatMap(written),
    connectors: loadMcpConfig(home).map((server) => {
      const prefix = `mcp_${server.name}_`.replace(/[^a-zA-Z0-9_-]/g, "_");
      return { name: server.name, command: server.command, asks: !server.trusted, tools: tools.filter((tool) => tool.startsWith(prefix)).map((tool) => tool.slice(prefix.length)) };
    }),
    keys: keysIn(home),
    machines: written(join(user, ".ssh", "config")).flatMap((file) => sshNames(file.text)),
    home,
    settings,
  };
}

/** What Oriel knows and uses that would otherwise only be in files. The owner's only, and never a key. */
export function insideRoutes(options: InsideOptions): RouteMount {
  return (app) => {
    app.get("/api/inside", ownerOnly((c) => c.json(inside(options))));
  };
}
