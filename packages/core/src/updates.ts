import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Hono } from "hono";
import { isRecord, readKept, writeKept } from "./kept-file.js";
import { ownerOnly } from "./ops-routes.js";
import type { Env, RouteMount } from "./server.js";

/** scripts/install.sh leaves this in the folder it made, holding where it put the commands. Only such a folder is updated. */
const MARK = ".installed-by-install-sh";
/** Set by the service file: something starts the core again when it stops with an error. */
const SERVICE_ENV = "ANNEX_SERVICE";
/** The exit code that asks the service to start the new version. */
export const RESTART_CODE = 75;

const FIRST_CHECK_MS = 2 * 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
const BUSY_RETRY_MS = 60_000;
const GIT_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 30 * 60_000;
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

export const VERSION: string = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

const parts = (version: string): number[] | null => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number) ?? null;

export function isNewer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at]! > y[at]!;
}

/** The newest release in `git ls-remote --tags`, such as "0.2.0". Tags that are not plain versions are left out. */
export function newestRelease(listed: string): string | null {
  const versions = [...listed.matchAll(/refs\/tags\/v(\d+\.\d+\.\d+)$/gm)].map((m) => m[1]!);
  return versions.reduce<string | null>((best, v) => (best === null || isNewer(v, best) ? v : best), null);
}

export type UpdateState = "idle" | "checking" | "installing" | "restart";

interface Saved {
  auto?: boolean;
  checked?: string;
  newest?: string;
  /** A version that did not install. It is not tried again by itself. */
  failed?: string;
  problem?: string;
}

export interface UpdatesView {
  version: string;
  newest: string | null;
  auto: boolean;
  state: UpdateState;
  checked: string | null;
  problem: string | null;
  /** Why this copy can't update itself, or null when it can. */
  manual: string | null;
}

export interface UpdatesOptions {
  file: string;
  /** Whether something is being worked on. Nothing restarts until it is finished. */
  busy: () => boolean;
  /** Closes everything and stops with RESTART_CODE. */
  restart: () => void;
  root?: string;
  version?: string;
  service?: boolean;
  listTags?: () => Promise<string>;
  install?: (version: string) => Promise<void>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).trim().slice(-600);

export class Updates {
  private state: UpdateState = "idle";
  private timer: NodeJS.Timeout | undefined;
  private readonly root: string;
  private readonly version: string;
  private readonly service: boolean;

  constructor(private readonly options: UpdatesOptions) {
    this.root = options.root ?? ROOT;
    this.version = options.version ?? VERSION;
    this.service = options.service ?? process.env[SERVICE_ENV] === "1";
  }

  private get saved(): Saved {
    return readKept<Saved>(this.options.file, {}, isRecord);
  }
  private save(change: Partial<Saved>): void {
    writeKept(this.options.file, `${JSON.stringify({ ...this.saved, ...change }, null, 2)}\n`);
  }

  view(): UpdatesView {
    const { auto = true, checked = null, newest, problem = null } = this.saved;
    const manual = existsSync(join(this.root, MARK)) ? null : "This copy wasn't made by the install script, so update it the way you installed it.";
    return { version: this.version, newest: newest && isNewer(newest, this.version) ? newest : null, auto, state: this.state, checked, problem, manual };
  }

  setAuto(auto: boolean): UpdatesView {
    this.save({ auto });
    if (auto) this.plan(0);
    return this.view();
  }

  start(): void {
    if (this.view().manual === null) this.plan(FIRST_CHECK_MS);
  }
  stop(): void {
    clearTimeout(this.timer);
  }
  private plan(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref();
  }

  /** One round by itself: look, and install what is new once nothing is being worked on. */
  async tick(): Promise<void> {
    let next = CHECK_EVERY_MS;
    try {
      if (this.state === "restart") {
        if (this.service && !this.restartWhenFree()) next = BUSY_RETRY_MS;
      } else if (this.view().auto && this.state === "idle") {
        const { newest } = await this.check();
        if (newest && newest !== this.saved.failed) {
          if (this.options.busy()) next = BUSY_RETRY_MS;
          else {
            await this.install();
            next = BUSY_RETRY_MS;
          }
        }
      }
    } catch (e) {
      console.error(`update error: ${message(e)}`);
    } finally {
      this.plan(next);
    }
  }

  async check(): Promise<UpdatesView> {
    if (this.state !== "idle") return this.view();
    this.state = "checking";
    try {
      const newest = newestRelease(await (this.options.listTags ?? (() => this.gitTags()))());
      this.save({ checked: new Date().toISOString(), problem: undefined, ...(newest ? { newest } : {}) });
    } catch (e) {
      this.save({ problem: `Couldn't look for updates: ${message(e)}` });
    } finally {
      this.state = "idle";
    }
    return this.view();
  }

  /** Builds and tries the newest release beside this one, puts it in place, and restarts when nothing is being worked on. */
  async install(): Promise<UpdatesView> {
    const { newest, manual } = this.view();
    if (this.state !== "idle" || !newest || manual) return this.view();
    this.state = "installing";
    try {
      await (this.options.install ?? ((v: string) => this.runInstaller(v)))(newest);
    } catch (e) {
      this.state = "idle";
      this.save({ failed: newest, problem: `${newest} didn't install, so ${this.version} is still running. ${message(e)}` });
      return this.view();
    }
    this.state = "restart";
    this.save({ failed: undefined, problem: undefined });
    console.log(`update: ${newest} is in place${this.service ? "" : "; restart the core to use it"}`);
    if (this.service && !this.restartWhenFree()) this.plan(BUSY_RETRY_MS);
    return this.view();
  }

  private restartWhenFree(): boolean {
    if (this.options.busy()) return false;
    // Late enough for the page that asked to hear the answer.
    setTimeout(() => (this.options.busy() ? this.plan(BUSY_RETRY_MS) : this.options.restart()), 500).unref();
    return true;
  }

  private gitTags(): Promise<string> {
    return new Promise((done, failed) => {
      execFile("git", ["-C", this.root, "ls-remote", "--tags", "--refs", "origin"], { timeout: GIT_TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (e, out, err) => (e ? failed(new Error(err.trim() || e.message)) : done(out)));
    });
  }

  private runInstaller(version: string): Promise<void> {
    const bin = readFileSync(join(this.root, MARK), "utf8").trim();
    const args = [join(this.root, "scripts", "install.sh"), "--dir", this.root, "--ref", `refs/tags/v${version}`, "--try", ...(bin ? ["--bin", bin] : [])];
    // A service has a short PATH, which may not hold the Node it runs on or that Node's npm.
    const env = { ...process.env, PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter), GIT_TERMINAL_PROMPT: "0" };
    return new Promise((done, failed) => {
      const child = spawn("/bin/sh", args, { env, stdio: ["ignore", "pipe", "pipe"], timeout: INSTALL_TIMEOUT_MS });
      let said = "";
      const hear = (chunk: Buffer) => (said = (said + chunk.toString()).slice(-4_000));
      child.stdout.on("data", hear);
      child.stderr.on("data", hear);
      child.once("error", failed);
      child.once("close", (code) => (code === 0 ? done() : failed(new Error(said.trim().split("\n").slice(-4).join(" ") || `the installer stopped with ${code}`))));
    });
  }
}

export function updateRoutes(updates: Updates): RouteMount {
  return (app: Hono<Env>) => {
    app.get("/api/updates", ownerOnly((c) => c.json(updates.view())));
    app.put("/api/updates", ownerOnly(async (c) => {
      const body = (await c.req.json().catch(() => null)) as { auto?: unknown } | null;
      return typeof body?.auto === "boolean" ? c.json(updates.setAuto(body.auto)) : c.json({ error: "auto must be true or false" }, 400);
    }));
    app.post("/api/updates/check", ownerOnly(async (c) => c.json(await updates.check())));
    app.post("/api/updates/install", ownerOnly((c) => {
      void updates.install();
      return c.json(updates.view(), 202);
    }));
  };
}
