import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "0f".repeat(32);
const HTTPS = "https://annex.example.com";
const HTTP = "http://192.168.1.20:4400";
const html = readFileSync(new URL("../frontend/index.html", import.meta.url), "utf8");

type Answers = Record<string, unknown>;
type Listener = (event: { preventDefault: () => void }) => unknown;

class Part {
  textContent = "";
  value = "";
  disabled = false;
  private listeners: Listener[] = [];
  constructor(public hidden: boolean) {}
  addEventListener(_kind: string, listener: Listener) {
    this.listeners.push(listener);
  }
  reset() {}
  async use() {
    for (const listener of this.listeners) await listener({ preventDefault: () => undefined });
    await settled();
  }
}

const settled = () => new Promise((done) => setTimeout(done, 5));
const partsOf = () => new Map([...html.matchAll(/<\w+ [^>]*\bid="([^"]+)"[^>]*>/g)].map((found) => [found[1]!, new Part(/\shidden/.test(found[0]))]));

async function openStartPage(answers: Answers) {
  const parts = partsOf();
  const classes = new Set<string>();
  const invoke = vi.fn(async (command: string, _given?: Record<string, unknown>) => {
    const answer = answers[command];
    return typeof answer === "function" ? answer() : answer;
  });
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } }, __ANNEX_PHONE_APP__: { key: async () => KEY } });
  vi.stubGlobal("document", {
    getElementById: (id: string) => parts.get(id) ?? null,
    body: { classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name), contains: (name: string) => classes.has(name) } },
  });
  await import("../frontend/start.js" as string);
  await settled();
  const part = (id: string) => parts.get(id)!;
  const shown = () => ["working", "problem", "left", "pair", "confirm"].filter((id) => !part(id).hidden);
  const calls = (command: string) => invoke.mock.calls.filter(([called]) => called === command).map(([, given]) => given);
  return { part, shown, calls, answers, classes };
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe("pairing on the first page", () => {
  const typed = (address: string) => ({ open_phone: { state: "notPaired" }, read_invitation: { address, code: "ABCDE-FGHJK" } });

  async function askedFor(address: string) {
    const page = await openStartPage(typed(address));
    await page.part("pair-form").use();
    return page;
  }

  it("pairs only after a yes, and forgets the invitation after a no", async () => {
    const page = await askedFor(HTTPS);
    expect(page.shown()).toEqual(["confirm"]);
    expect(page.part("confirm-address").textContent).toBe(HTTPS);
    expect(page.calls("pair_phone")).toEqual([]);
    await page.part("no").use();
    expect(page.shown()).toEqual(["pair"]);
    expect(page.calls("pair_phone")).toEqual([]);
  });

  it("warns of an unencrypted address, and says yes to one only when the warning was shown", async () => {
    for (const [address, isUnencrypted] of [[HTTP, true], [HTTPS, false]] as const) {
      vi.resetModules();
      const page = await askedFor(address);
      expect(page.part("unencrypted").hidden).toBe(!isUnencrypted);
      await page.part("yes").use();
      expect(page.calls("pair_phone")).toEqual([{ address, code: "ABCDE-FGHJK", acceptsUnencrypted: isUnencrypted }]);
    }
  });
});

describe("the camera on the first page", () => {
  const SCAN = "plugin:barcode-scanner|scan";
  const ASK = "plugin:barcode-scanner|request_permissions";
  const CHECK = "plugin:barcode-scanner|check_permissions";
  const unpaired = { open_phone: { state: "notPaired" }, read_invitation: { address: HTTPS, code: "A" } };

  it("is asked for only when the person taps Scan, and not used after a no", async () => {
    const page = await openStartPage({ ...unpaired, [CHECK]: { camera: "prompt" }, [ASK]: { camera: "denied" } });
    expect(page.calls(CHECK)).toEqual([]);
    await page.part("scan").use();
    expect(page.calls(ASK)).toHaveLength(1);
    expect(page.calls(SCAN)).toEqual([]);
    expect(page.part("pair-problem").textContent).toContain("not allowed");
  });

  it("is put away after a code, a failure and a cancel", async () => {
    const scans = { read: { content: "annex://pair" }, failed: () => { throw new Error("no camera"); } };
    for (const [end, answer] of Object.entries(scans)) {
      vi.resetModules();
      const page = await openStartPage({ ...unpaired, [CHECK]: { camera: "granted" }, [SCAN]: answer });
      await page.part("scan").use();
      expect(page.classes.size, end).toBe(0);
      expect(page.part("scanning").hidden, end).toBe(true);
      expect(page.shown(), end).toEqual([end === "read" ? "confirm" : "pair"]);
    }
    vi.resetModules();
    const page = await openStartPage({ ...unpaired, [CHECK]: { camera: "granted" }, [SCAN]: () => new Promise(() => undefined) });
    void page.part("scan").use();
    await settled();
    expect(page.part("scanning").hidden).toBe(false);
    await page.part("stop-scan").use();
    expect(page.part("scanning").hidden).toBe(true);
    expect(page.calls("plugin:barcode-scanner|cancel")).toHaveLength(1);
  });
});

describe("signing out on the first page", () => {
  const WARNING = "This phone's token may still be valid.";

  it("sends the key of this load, and never shows a failed sign-out as done", async () => {
    const page = await openStartPage({ open_phone: { state: "problem", text: "cannot be read", address: null }, sign_out: () => { throw new Error("refused"); } });
    expect(page.shown()).toEqual(["problem"]);
    await page.part("forget").use();
    expect(page.calls("sign_out")).toEqual([{ page: KEY }]);
    expect(page.shown()).toEqual(["problem"]);
    expect(page.part("problem-text").textContent).toBe("refused");
    await page.part("share").use();
    expect(page.calls("open_share_link")).toEqual([{ page: KEY, link: "" }]);
  });

  it("keeps the warning through another wipe, and drops it only when the person goes on", async () => {
    const page = await openStartPage({ open_phone: { state: "leftBehind", text: WARNING }, sign_out: WARNING });
    expect(page.part("left-text").textContent).toBe(WARNING);
    await page.part("wipe-again").use();
    expect(page.shown()).toEqual(["left"]);
    expect(page.calls("dismiss_warning")).toEqual([]);
    page.answers.dismiss_warning = () => { throw new Error("the key store is locked"); };
    await page.part("go-on").use();
    expect(page.shown()).toEqual(["left"]);
    page.answers.dismiss_warning = null;
    page.answers.open_phone = { state: "notPaired" };
    await page.part("go-on").use();
    expect(page.calls("dismiss_warning")).toHaveLength(2);
    expect(page.shown()).toEqual(["pair"]);
  });
});
