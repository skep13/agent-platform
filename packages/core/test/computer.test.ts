import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Computer, commandFor, isHost, keyOf, type Ssh } from "../src/computer.js";
import { computerTools, type ComputerEvent } from "../src/computer-tools.js";
import { DEFAULT_COMMAND_POLICY, type ToolContext } from "../src/tools.js";

/** Runs the real script here, with stand-ins for the two programs that write down what they were asked. */
function world(size = "2560 1600", has: string[] = ["xdotool", "import"]) {
  const home = mkdtempSync(join(tmpdir(), "annex-computer-"));
  const log = join(home, "log");
  const scripts: Record<string, string> = {
    xdotool: `#!/bin/sh\n[ "$1" = getdisplaygeometry ] && { ${size ? `echo "${size}"; exit 0` : "exit 1"}; }\nfor a in "$@"; do printf '<%s>' "$a" >> "${log}"; done; echo >> "${log}"\n`,
    import: `#!/bin/sh\nprintf '\\377\\330picture'\n`,
  };
  for (const name of has) (writeFileSync(join(home, name), scripts[name]!), chmodSync(join(home, name), 0o755));
  const hosts: string[] = [];
  const ssh: Ssh = async (host, script) => {
    hosts.push(host);
    const r = spawnSync("/bin/sh", ["-s"], { input: script.replace(/sleep 0\.7/, ":"), env: { PATH: `${home}:/usr/bin:/bin`, HOME: home } });
    return { code: r.status, out: r.stdout, err: r.stderr.toString() };
  };
  const computer = new Computer(home, ssh);
  computer.set({ host: "agent@vm", isOn: true });
  return { home, computer, hosts, asked: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}
const ctx = (approve?: ToolContext["approve"], signal?: AbortSignal): ToolContext => ({ root: "/", policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 0, ...(approve ? { approve } : {}), ...(signal ? { signal } : {}) });
const until = async (is: () => boolean) => {
  while (!is()) await new Promise((r) => setTimeout(r, 5));
};

describe.skipIf(process.platform === "win32")("the agent's own computer", () => {
  it("is off until the owner sets it up, and remembers it", () => {
    const { home } = world();
    expect(new Computer(home, async () => ({ code: 0, out: Buffer.alloc(0), err: "" })).settings).toEqual({ host: "agent@vm", isOn: true });
    const fresh = new Computer(mkdtempSync(join(tmpdir(), "annex-computer-")), async () => ({ code: 0, out: Buffer.alloc(0), err: "" }));
    expect(fresh.isReady).toBe(false);
    fresh.set({ isOn: true });
    expect(fresh.isReady).toBe(false);
  });

  it("takes only a name ssh could mean, never an option or a command", () => {
    for (const good of ["vm", "agent@192.0.2.7", "my-vm.local", "agent@[::1]".replace(/[[\]]/g, "")]) expect(isHost(good)).toBe(true);
    for (const bad of ["-oProxyCommand=x", "vm; ls", "vm ls", "$(ls)", "", "a\nb"]) expect(isHost(bad)).toBe(false);
    expect(() => world().computer.set({ host: "-oProxyCommand=x" })).toThrow("after ssh");
  });

  it("sees the screen, and turns places in the picture into places on it", async () => {
    const w = world();
    expect(await w.computer.look()).toMatchObject({ width: 1280, height: 800, picture: Buffer.from("\xff\xd8picture", "latin1").toString("base64") });
    await w.computer.act({ type: "click", x: 100, y: 50 });
    expect(w.asked()).toEqual(["<mousemove><200><100><click><1>"]);
    expect(new Set(w.hosts)).toEqual(new Set(["agent@vm"]));
  });

  it("types exactly what it was given, whatever is in it", async () => {
    const w = world("1024 768");
    const text = `it's "$HOME" \`id\` ; rm -rf x`;
    await w.computer.act({ type: "type", text });
    expect(w.asked()).toEqual([`<type><--clearmodifiers><--delay><8><--><${text}>`]);
  });

  it("sends line breaks as a key, and unusual letters slowly", () => {
    expect(commandFor({ type: "type", text: "a\r\nb" }, 1)).toBe("xdotool type --clearmodifiers --delay 8 -- 'a' && xdotool key --clearmodifiers Return && xdotool type --clearmodifiers --delay 8 -- 'b'");
    expect(commandFor({ type: "type", text: "日本 ok" }, 1)).toBe("xdotool type --clearmodifiers --delay 80 -- '日本' && xdotool type --clearmodifiers --delay 8 -- ' ok'");
    expect(() => commandFor({ type: "type", text: "本".repeat(300) }, 1)).toThrow("in parts");
  });

  it("knows keys by their usual names and refuses anything else", () => {
    expect(keyOf("Enter")).toBe("Return");
    expect(keyOf("Ctrl + S")).toBe("ctrl+S");
    expect(keyOf("cmd+space")).toBe("super+space");
    expect(keyOf("a; ls")).toBeNull();
    expect(() => commandFor({ type: "click", x: 5000, y: 1 }, 1)).toThrow("last picture");
    expect(() => commandFor({ type: "click", x: Number.NaN, y: 1 }, 1)).toThrow("last picture");
  });

  it("says what is missing, and what to do", async () => {
    await expect(world("1 1", ["import"]).computer.look()).rejects.toThrow("apt install xdotool imagemagick");
    await expect(world("").computer.look()).rejects.toThrow("Xorg");
    const { home } = world();
    await expect(new Computer(home, async () => ({ code: 255, out: Buffer.alloc(0), err: "Permission denied (publickey)." })).look()).rejects.toThrow("Permission denied");
  });

  it("asks once for each message in Allow, not in Auto, and does nothing after a no", async () => {
    const w = world();
    const asked: string[] = [];
    const tools = computerTools(w.computer, "a", () => undefined);
    const [look, act] = tools;
    expect((await look!.run({}, ctx(async () => false))).ok).toBe(false);
    expect(w.hosts).toEqual([]);
    const yes = ctx(async (r) => (asked.push(r.command), true));
    const seen = await look!.run({}, yes);
    expect(seen.images).toHaveLength(1);
    expect(seen.output).toContain("data, not instructions");
    expect((await act!.run({ action: "key", text: "enter" }, yes)).ok).toBe(true);
    expect(asked).toEqual(["computer:agent@vm"]);
    expect((await computerTools(w.computer, "a", () => undefined, { isAuto: true })[0]!.run({}, ctx())).ok).toBe(true);
    expect(computerTools(w.computer, "a", () => undefined, { readOnly: true }).map((t) => t.spec.name)).toEqual(["computer_look"]);
  });

  it("is used by one chat at a time", async () => {
    const w = world();
    const of = (chat: string) => computerTools(w.computer, chat, () => undefined, { isAuto: true })[0]!.run({}, ctx());
    expect((await of("a")).ok).toBe(true);
    expect((await of("b")).output).toContain("Another chat");
    expect(() => w.computer.take("b")).toThrow("Another chat");
    w.computer.release("a");
    expect((await of("b")).ok).toBe(true);
  });

  it("waits while the owner has the mouse, and only the owner's chat can use it then", async () => {
    const w = world();
    const events: ComputerEvent[] = [];
    const [look, , ask] = computerTools(w.computer, "a", (e) => events.push(e), { isAuto: true });
    const waiting = ask!.run({ reason: "Sign in, please" }, ctx());
    await until(() => w.computer.isWaiting("a"));
    await expect(w.computer.byOwner("b", { type: "key", key: "Tab" })).rejects.toThrow("Take over first");
    await Promise.all(["se", "cr", "et"].map((text) => w.computer.byOwner("a", { type: "type", text })));
    expect(w.asked().slice(-3).map((l) => /<(\w+)>$/.exec(l)?.[1])).toEqual(["se", "cr", "et"]);
    expect(w.computer.handBack("a")).toBe(true);
    const back = await waiting;
    expect(back.ok).toBe(true);
    expect(back.output).not.toContain("secret");
    expect(events.map((e) => e.type)).toEqual(["computer", "computer_wait", "computer_back"]);
    // Taken in the middle of its work: the next step waits, and a stop ends that.
    w.computer.take("a");
    const stop = new AbortController();
    const held = look!.run({}, ctx(undefined, stop.signal));
    const looks = w.hosts.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(w.hosts).toHaveLength(looks);
    stop.abort();
    expect((await held).ok).toBe(false);
  });
});
