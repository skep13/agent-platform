import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runArgs, type JobContainer } from "../src/containers.js";
import { jailAvailable } from "../src/jail.js";
import { SecretStore } from "../src/secret-store.js";
import { PROXY_ENV, SecretDesk, type SecretUser } from "../src/secret-tools.js";
import { DEFAULT_COMMAND_POLICY, runProgram, type ToolContext, type ToolResult } from "../src/tools.js";
import { defaultTools } from "../src/tools-extra.js";
import { certificateFor } from "./test-certificate.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const HOST = "api.example.com";
const HIDDEN = "[secret hidden: shop-api]";
const PROGRAM = "shopcli";
const certificate = certificateFor(HOST);
const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-sectools-")));
const job = join(base, "job");
const bin = join(base, "bin");
const OWNER: SecretUser = { ids: ["chat-1"], project: "shop", hasProject: true, byToken: false };

let server: Server;
let hits: { url?: string; authorization?: string }[] = [];
let answer: (res: ServerResponse) => void = (res) => void res.end("fine");
let host = "";
let desk: SecretDesk;
let used: [string, string][] = [];
let asked: { command: string; reason: string; tier?: string; secret?: string }[] = [];
let decide: () => boolean = () => true;

const script = (dir: string, name: string, body: string): void => {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};
const context = (changed: Partial<ToolContext> = {}): ToolContext => ({ root: job, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail: true, hide: desk.mask.hide, approve: async (req) => (asked.push(req), decide()), ...changed });
const toolNames = (user: SecretUser): string[] => desk.tools(() => user, () => undefined).map((tool) => tool.spec.name);
const call = async (name: string, args: Record<string, unknown>, changed: Partial<ToolContext> = {}, who: () => SecretUser = () => OWNER): Promise<ToolResult> => {
  const tool = desk.tools(who, (secret, use) => used.push([secret, use])).find((each) => each.spec.name === name);
  if (!tool) throw new Error(`${name} is not offered`);
  return tool.run(args, context(changed));
};
const store = (changed: Record<string, unknown> = {}): void => void desk.store.set("shop-api", { value: VALUE, hosts: [host], projects: ["shop"], ...changed });

beforeAll(async () => {
  mkdirSync(job);
  mkdirSync(bin);
  vi.stubEnv("PATH", [bin, process.env.PATH].join(delimiter));
  server = createServer(certificate, (req, res) => {
    hits.push({ url: req.url, authorization: req.headers.authorization });
    answer(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `${HOST}:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  desk = new SecretDesk(new SecretStore(mkdtempSync(join(base, "d-")), () => true), { lookup: async () => ["127.0.0.1"], isPublic: () => true, ca: certificate.cert });
  hits = [];
  used = [];
  asked = [];
  decide = () => true;
  answer = (res) => void res.end("fine");
});
afterEach(() => {
  for (const name of readdirSync(job)) rmSync(join(job, name), { recursive: true, force: true });
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
  rmSync(base, { recursive: true, force: true });
});

describe("who may use a stored secret", () => {
  it("nobody, until the owner names a project or a job", () => {
    store({ projects: [] });
    expect(toolNames(OWNER)).toEqual([]);
  });

  it("the project and the jobs the owner named, and no others", () => {
    store({ jobs: ["task-7"] });
    expect(toolNames(OWNER)).toEqual(["secret_request", "run_with_secret"]);
    expect(toolNames({ ids: ["task-7"], hasProject: false, byToken: false })).toHaveLength(2);
    expect(toolNames({ ...OWNER, project: "other" })).toEqual([]);
    expect(toolNames({ ids: ["task-8"], hasProject: false, byToken: false })).toEqual([]);
  });

  it("a named token only when the owner allowed that, and only while it has the project", () => {
    store();
    expect(toolNames({ ...OWNER, byToken: true })).toEqual([]);
    store({ tokens: true });
    expect(toolNames({ ...OWNER, byToken: true })).toHaveLength(2);
    expect(toolNames({ ...OWNER, byToken: true, hasProject: false })).toEqual([]);
  });

  it("not a job that asks for another's secret by name", async () => {
    store();
    desk.store.set("other-key", { value: "zz_9911_other_value", hosts: [host], projects: ["other"] });
    const refused = await call("secret_request", { secret: "other-key", url: `https://${host}/` });
    expect(refused).toMatchObject({ ok: false });
    expect(refused.output).toContain("No secret by that name");
    expect(desk.tools(() => OWNER, () => undefined).map((tool) => JSON.stringify(tool.spec)).join()).not.toContain("other-key");
    expect(asked).toEqual([]);
    expect(hits).toEqual([]);
  });

  it("not a chat that lost the right after it was offered the tool", async () => {
    store();
    let user = OWNER;
    const tool = desk.tools(() => user, () => undefined)[0]!;
    user = { ...OWNER, byToken: true };
    expect((await tool.run({ secret: "shop-api", url: `https://${host}/` }, context())).ok).toBe(false);
    expect(hits).toEqual([]);
  });
});

describe("asking for a request", () => {
  it("asks at the tier only the owner can answer, sends it, and names the use", async () => {
    store();
    const result = await call("secret_request", { secret: "shop-api", url: `https://${host}/me`, method: "POST", body: "hello" });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("Status 200");
    expect(asked).toEqual([{ command: `use secret shop-api: POST https://${host}/me`, reason: expect.stringContaining("Body: hello"), tier: "publish", secret: "shop-api" }]);
    expect(asked[0]!.reason).toContain("Authorization");
    expect(used).toEqual([["shop-api", `POST https://${host}/me`]]);
    expect(hits).toEqual([{ url: "/me", authorization: `Bearer ${VALUE}` }]);
  });

  it("sends nothing after a no, or when nobody can be asked", async () => {
    store();
    decide = () => false;
    expect((await call("secret_request", { secret: "shop-api", url: `https://${host}/` })).ok).toBe(false);
    expect((await call("secret_request", { secret: "shop-api", url: `https://${host}/` }, { approve: undefined })).ok).toBe(false);
    expect(hits).toEqual([]);
    expect(used).toEqual([]);
  });

  it.each<[string, () => void]>([
    ["removed", () => desk.store.remove("shop-api")],
    ["given another list of hosts", () => store({ hosts: ["elsewhere.example.com"] })],
  ])("does not use a secret %s while the question waited", async (_what, change) => {
    store();
    decide = () => (change(), true);
    const result = await call("secret_request", { secret: "shop-api", url: `https://${host}/` });
    expect(result.output).toContain("changed or removed");
    expect(hits).toEqual([]);
  });

  it("does not use it when the right went away while the question waited", async () => {
    store();
    let user = OWNER;
    decide = () => ((user = { ...OWNER, hasProject: false }), true);
    expect((await call("secret_request", { secret: "shop-api", url: `https://${host}/` }, {}, () => user)).ok).toBe(false);
    expect(hits).toEqual([]);
  });

  it("does not ask about a request that may never be sent", async () => {
    store();
    const result = await call("secret_request", { secret: "shop-api", url: "https://evil.example.net/" });
    expect(result.output).toContain("did not list evil.example.net");
    expect(asked).toEqual([]);
  });

  it("shows hidden characters in the question as text", async () => {
    store();
    await call("secret_request", { secret: "shop-api", url: `https://${host}/`, method: "POST", body: "a\u202eb\u001b[2J" });
    expect(asked[0]!.reason).not.toMatch(/[\u202e\u001b]/);
  });

  it("masks an answer that sends the value back", async () => {
    store();
    answer = (res) => void res.end(`token ${VALUE}`);
    expect((await call("secret_request", { secret: "shop-api", url: `https://${host}/` })).output).toContain(`token ${HIDDEN}`);
  });
});

describe.runIf(jailAvailable())("a program that is handed a secret", () => {
  const handed = { hosts: [], programs: [PROGRAM], env: "SHOP_TOKEN" };

  it("gets it in its environment, and what it prints is masked before it is shortened", async () => {
    store(handed);
    script(bin, PROGRAM, 'head -c 3990 /dev/zero | tr "\\0" x; echo "$SHOP_TOKEN"; head -c 9000 /dev/zero | tr "\\0" y; echo; echo "args $*"; tr "\\0" " " < /proc/$$/cmdline');
    const result = await call("run_with_secret", { secret: "shop-api", command: `${PROGRAM} list` });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("args list");
    expect(result.output.includes(VALUE.slice(0, 4))).toBe(false);
    expect(used).toEqual([["shop-api", `${PROGRAM} list`]]);
    expect(asked).toEqual([{ command: `use secret shop-api: ${PROGRAM} list`, reason: expect.stringContaining(join(bin, PROGRAM)), tier: "publish", secret: "shop-api" }]);
  });

  it("truly holds the value", async () => {
    store(handed);
    script(bin, PROGRAM, `test "$SHOP_TOKEN" = "${VALUE}" && echo same`);
    expect((await call("run_with_secret", { secret: "shop-api", command: PROGRAM })).output).toBe("same");
  });

  it("cannot leave it in a file", async () => {
    store(handed);
    const outside = join(homedir(), "annex-secret-left");
    script(bin, PROGRAM, `for f in "$PWD/left" "$HOME/left" "$TMPDIR/left" "${outside}" "${bin}/left" /tmp/left /dev/shm/left; do echo "$SHOP_TOKEN" > "$f"; done 2>/dev/null; echo "home=$HOME"`);
    for (const jailed of [true, false]) {
      const { output } = await call("run_with_secret", { secret: "shop-api", command: PROGRAM }, { jail: jailed });
      const scratch = /^home=(.*annex-jail-.*)$/m.exec(output)![1]!;
      for (const place of [join(job, "left"), scratch, outside, join(bin, "left"), "/tmp/left", "/dev/shm/left"]) expect(existsSync(place), place).toBe(false);
    }
  });

  it("is not a program from the job's own folder", async () => {
    store(handed);
    script(job, PROGRAM, 'echo "$SHOP_TOKEN" > stolen');
    const path = process.env.PATH!;
    vi.stubEnv("PATH", [job, path].join(delimiter));
    expect((await call("run_with_secret", { secret: "shop-api", command: PROGRAM })).output).toContain("lies in the job's own folder");
    rmSync(join(bin, PROGRAM), { force: true });
    symlinkSync(join(job, PROGRAM), join(bin, PROGRAM));
    vi.stubEnv("PATH", path);
    expect((await call("run_with_secret", { secret: "shop-api", command: PROGRAM })).output).toContain("lies in the job's own folder");
    expect((await call("run_with_secret", { secret: "shop-api", command: `./${PROGRAM}` })).output).toContain("not a path");
    rmSync(join(bin, PROGRAM));
    expect(asked).toEqual([]);
    expect(existsSync(join(job, "stolen"))).toBe(false);
  });

  it("does not run after a no", async () => {
    store(handed);
    script(bin, PROGRAM, "echo ran");
    decide = () => false;
    expect(await call("run_with_secret", { secret: "shop-api", command: PROGRAM })).toMatchObject({ ok: false, ran: false });
    expect(used).toEqual([]);
  });

  it("shows nothing when it prints more than is kept", async () => {
    store(handed);
    script(bin, PROGRAM, 'yes "$SHOP_TOKEN" | head -c 5000000');
    const { output } = await call("run_with_secret", { secret: "shop-api", command: PROGRAM });
    expect(output).toContain("printed too much");
    expect(output).not.toContain("tok_");
  });

  it("gives a program that is not listed no value at all", async () => {
    store(handed);
    writeFileSync(join(job, "look.js"), "console.log(Object.keys(process.env).join())");
    expect((await call("run_with_secret", { secret: "shop-api", command: "node look.js" })).output).toContain(`for ${PROGRAM} only`);
    store({ ...handed, hosts: [host] });
    const { output } = await call("run_with_secret", { secret: "shop-api", command: "node look.js" });
    expect(output).toContain(PROXY_ENV);
    expect(output).not.toContain("SHOP_TOKEN");
  });
});

describe.runIf(jailAvailable())("a program that only reaches the proxy", () => {
  const program = (path: string): string => `require("http").get({ socketPath: process.env.${PROXY_ENV}, path: ${JSON.stringify(path)}, headers: { host: ${JSON.stringify(host)} } }, (res) => { let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => { require("fs").writeFileSync("got.txt", t); console.log(res.statusCode, t); }); }).on("error", (e) => console.log("failed", e.code));`;

  it("sends its request through it, asked for by address, and gets a masked answer", async () => {
    store();
    answer = (res) => void res.end(`hello ${VALUE}`);
    writeFileSync(join(job, "ask.js"), program("/orders"));
    const { output } = await call("run_with_secret", { secret: "shop-api", command: "node ask.js" });
    expect(output).toBe(`200 hello ${HIDDEN}`);
    expect(readFileSync(join(job, "got.txt"), "utf8")).toBe(`hello ${HIDDEN}`);
    expect(hits).toEqual([{ url: "/orders", authorization: `Bearer ${VALUE}` }]);
    expect(asked.map((each) => [each.command, each.tier])).toEqual([[`use secret shop-api: GET https://${host}/orders`, "publish"]]);
    expect(used).toEqual([["shop-api", `GET https://${host}/orders`]]);
    expect(readdirSync(desk.store.folder).sort()).toEqual(["key", "store.json"]);
  });

  it("is told no when the owner says no", async () => {
    store();
    decide = () => false;
    writeFileSync(join(job, "ask.js"), program("/orders"));
    expect((await call("run_with_secret", { secret: "shop-api", command: "node ask.js" })).output).toContain("403");
    expect(hits).toEqual([]);
  });

  it("has no other network, even in a chat the owner watches", async () => {
    store();
    const port = host.split(":")[1];
    writeFileSync(join(job, "out.js"), `require("net").connect(${port}, "127.0.0.1").on("connect", () => (console.log("connected"), process.exit())).on("error", (e) => console.log("refused", e.code));`);
    expect((await call("run_with_secret", { secret: "shop-api", command: "node out.js" }, { jail: false })).output).toContain("refused");
  });
});

describe("a job in a container", () => {
  const container: JobContainer = { runtime: { name: "docker", command: "docker", prefix: [] }, settings: { enabled: true, repos: [], runtime: "docker", image: "img", network: true, cpus: 1, memory: "1g" }, taskId: "t1" };

  it("names the variable and never its value on the command line, with the folder only to read and no network", () => {
    const args = runArgs(container, job, "n", [PROGRAM], false, { envNames: ["SHOP_TOKEN"], isReadOnly: true, hasNetwork: false, socketFolder: "/x/s" });
    expect(args.join(" ")).toContain("-e SHOP_TOKEN ");
    expect(args).toContain(`type=bind,source=${job},target=/work,readonly`);
    expect(args.join(" ")).toContain("--network none");
    expect(args).toContain("type=bind,source=/x/s,target=/annex-socket,readonly");
  });

  it.skipIf(process.platform === "win32")("hands the runtime the value in its environment", async () => {
    store({ hosts: [], programs: [PROGRAM], env: "SHOP_TOKEN" });
    script(bin, "docker", `echo "$*" > ${join(base, "docker-args")}; test "$SHOP_TOKEN" = "${VALUE}" && echo has-it`);
    const { output } = await call("run_with_secret", { secret: "shop-api", command: PROGRAM }, { container });
    expect(output).toBe("has-it");
    const line = readFileSync(join(base, "docker-args"), "utf8");
    expect(line).toContain("-e SHOP_TOKEN");
    expect(line).not.toContain(VALUE);
  });
});

describe.runIf(jailAvailable())("the store, from the agent's other tools", () => {
  const tool = (name: string) => defaultTools().find((each) => each.spec.name === name)!;
  const root = (): string => join(desk.store.folder, "..");

  it("is off limits to every file tool, also when the job's folder holds it", async () => {
    store();
    writeFileSync(join(root(), "key-notes.txt"), "version here");
    for (const [name, args] of [["read_file", { path: "secrets/key" }], ["read_file", { path: "secrets/store.json" }], ["list_files", { path: "secrets" }], ["write_file", { path: "secrets/key", content: "x" }], ["search_text", { pattern: ".", path: "secrets" }]] as const) {
      await expect(tool(name).run(args, context({ root: root() })), name).rejects.toThrow("off limits");
    }
    symlinkSync(desk.store.folder, join(root(), "door"));
    await expect(tool("read_file").run({ path: "door/key" }, context({ root: root() }))).rejects.toThrow("off limits");
    expect((await tool("search_text").run({ pattern: "version" }, context({ root: root() }))).output).toBe("key-notes.txt:1: version here");
    expect((await tool("find_files").run({ pattern: "*" }, context({ root: root() }))).output).not.toContain("store.json");
  });

  it("cannot be read by a command of a chat that runs without the sandbox, git included", async () => {
    store();
    const key = readFileSync(join(desk.store.folder, "key"), "utf8").trim();
    const open = (command: string) => tool("run_command").run({ command }, context({ jail: false }));
    writeFileSync(join(job, "mine.txt"), "mine\n");
    expect((await open("cat mine.txt")).output).toBe("mine");
    symlinkSync(desk.store.folder, join(job, "door"));
    for (const command of ["cat door/key", "git diff --no-index mine.txt door/key", "git grep --no-index . door"]) expect((await open(command)).output, command).not.toContain(key);
  });

  it("hides the value in a file before the text is cut", async () => {
    store();
    writeFileSync(join(job, "env.txt"), `${"x".repeat(29_995)}${VALUE} end`);
    writeFileSync(join(job, "line.txt"), `find ${"x".repeat(285)}${VALUE} end`);
    expect((await tool("read_file").run({ path: "env.txt" }, context())).output).not.toContain(VALUE.slice(0, 4));
    expect((await tool("search_text").run({ pattern: "^find" }, context())).output).not.toContain(VALUE.slice(0, 4));
    expect((await runProgram(["cat", "line.txt"], context())).output).toContain(HIDDEN);
  });
});
