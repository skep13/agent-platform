import { createDecipheriv, createECDH } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Alerts } from "../src/alerts.js";
import { alertKindOf, pushAlertChannels } from "../src/alert-push.js";
import { Auth } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import { contentKeys } from "../src/push-crypto.js";
import { PushService, type AlertKind, type PushTransport } from "../src/push.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

const tempDir = () => mkdtempSync(join(tmpdir(), "annex-alert-push-"));
const SUBJECT = "https://annex.example.test";
const kindOfWatcher = (name: string) => (name === "queue" ? ("queue" as const) : name === "ci" ? ("ci" as const) : undefined);

const ALL_ON = { runs: true, watchers: true, bottlenecks: true };

function fakePush(subscribers = 1, switches = ALL_ON) {
  const sent: AlertKind[] = [];
  const push = {
    subscriptionCount: () => subscribers,
    alertSwitches: () => switches,
    notifyAlert: async (kind: AlertKind) => (sent.push(kind), { sent: 1, failed: 0 }),
  };
  return { push, sent };
}

describe("which kind an alert is", () => {
  it("tells runs, watchers and the queue's bottleneck warnings apart", () => {
    expect(alertKindOf("Runs", kindOfWatcher)).toBe("runs");
    expect(alertKindOf("Run train-1", kindOfWatcher)).toBe("runs");
    expect(alertKindOf("Watcher ci", kindOfWatcher)).toBe("watchers");
    expect(alertKindOf("Watcher queue", kindOfWatcher)).toBe("bottlenecks");
    expect(alertKindOf("Watcher gone", kindOfWatcher)).toBe("watchers");
    expect(alertKindOf("Something else", kindOfWatcher)).toBeNull();
  });
});

describe("alerts as Web Push", () => {
  it("sends a run, a watcher and a bottleneck alert, each with its own kind", async () => {
    const { push, sent } = fakePush();
    const alerts = new Alerts(() => pushAlertChannels(push, () => SUBJECT, kindOfWatcher));
    await alerts.raise("Run a", "failed");
    await alerts.raise("Watcher ci", "build failing");
    await alerts.raise("Watcher queue", "gpu is the bottleneck");
    expect(sent).toEqual(["runs", "watchers", "bottlenecks"]);
    expect(alerts.recent().map((a) => a.sent)).toEqual([["push"], ["push"], ["push"]]);
  });

  it("is not a channel while nobody has subscribed", async () => {
    const { push, sent } = fakePush(0);
    expect(pushAlertChannels(push, () => SUBJECT, kindOfWatcher)).toEqual([]);
    const alerts = new Alerts(() => pushAlertChannels(push, () => SUBJECT, kindOfWatcher));
    await alerts.raise("Run a", "failed");
    expect(sent).toEqual([]);
  });

  it("holds run and watcher pushes in quiet hours and sends one push afterwards", async () => {
    let quiet = true;
    const { push, sent } = fakePush();
    const alerts = new Alerts(() => pushAlertChannels(push, () => SUBJECT, kindOfWatcher), () => new Date(), () => quiet);
    await alerts.raise("Run a", "failed");
    await alerts.raise("Watcher ci", "build failing");
    await alerts.raise("Watcher queue", "gpu is the bottleneck");
    expect(sent).toEqual([]);
    quiet = false;
    await alerts.sendHeld();
    expect(sent).toEqual(["held"]);
    await alerts.sendHeld();
    expect(sent).toEqual(["held"]);
  });

  it("keeps held alerts when the push service takes none, and tries again", async () => {
    let quiet = true;
    let working = false;
    const sent: AlertKind[] = [];
    const push = { subscriptionCount: () => 1, alertSwitches: () => ALL_ON, notifyAlert: async (kind: AlertKind) => (working ? (sent.push(kind), { sent: 1, failed: 0 }) : { sent: 0, failed: 1 }) };
    const alerts = new Alerts(() => pushAlertChannels(push, () => SUBJECT, kindOfWatcher), () => new Date(), () => quiet);
    await alerts.raise("Run a", "failed");
    quiet = false;
    await alerts.sendHeld();
    expect(alerts.heldCount()).toBe(1);
    working = true;
    await alerts.sendHeld();
    expect(sent).toEqual(["held"]);
    expect(alerts.heldCount()).toBe(0);
  });
});

const b64 = (value: string) => Buffer.from(value, "base64url");
const RECEIVER_PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
const RECEIVER_AUTH = "BTBZMqHH6r4Tts7J_aSIgg";

function decryptAsUserAgent(body: Buffer): string {
  const salt = body.subarray(0, 16);
  const idLength = body[20]!;
  const senderPublic = body.subarray(21, 21 + idLength);
  const record = body.subarray(21 + idLength);
  const receiver = createECDH("prime256v1");
  receiver.setPrivateKey(b64(RECEIVER_PRIVATE));
  const { key, nonce } = contentKeys(receiver.computeSecret(senderPublic), b64(RECEIVER_AUTH), receiver.getPublicKey(), senderPublic, salt);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(record.subarray(-16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  return padded.subarray(0, -1).toString("utf8");
}

describe("a switch per kind of alert", () => {
  it("pushes only the kinds that are on, and does not call a muted alert sent or failed", async () => {
    const { push, sent } = fakePush(1, { runs: true, watchers: false, bottlenecks: false });
    const alerts = new Alerts(() => pushAlertChannels(push, () => SUBJECT, kindOfWatcher));
    await alerts.raise("Watcher ci", "build failing");
    await alerts.raise("Watcher queue", "gpu is the bottleneck");
    await alerts.raise("Run a", "failed");
    expect(sent).toEqual(["runs"]);
    expect(alerts.recent().map((a) => [a.sent, a.failed])).toEqual([[[], []], [[], []], [["push"], []]]);
  });

  it("sends the push after quiet hours only when a held alert is of a kind that is on, and holds nothing back", async () => {
    let quiet = true;
    const { push, sent } = fakePush(1, { runs: true, watchers: false, bottlenecks: true });
    const alerts = new Alerts(() => pushAlertChannels(push, () => SUBJECT, kindOfWatcher), () => new Date(), () => quiet);
    await alerts.raise("Watcher ci", "build failing");
    quiet = false;
    await alerts.sendHeld();
    expect(sent).toEqual([]);
    expect(alerts.heldCount()).toBe(0);
    quiet = true;
    await alerts.raise("Watcher ci", "build failing");
    await alerts.raise("Run a", "failed");
    quiet = false;
    await alerts.sendHeld();
    expect(sent).toEqual(["held"]);
  });

  it("keeps the switches over a restart, all on at first, and refuses a file or a body it cannot read", () => {
    const dir = tempDir();
    expect(new PushService(dir).alertSwitches()).toEqual(ALL_ON);
    expect(new PushService(dir).setAlertSwitches({ watchers: false })).toEqual({ ...ALL_ON, watchers: false });
    expect(new PushService(dir).setAlertSwitches({ runs: false })).toEqual({ runs: false, watchers: false, bottlenecks: true });
    for (const bad of [null, [], { held: false }, { runs: "no" }, {}]) expect(() => new PushService(dir).setAlertSwitches(bad)).toThrow(/runs, watchers, bottlenecks/);
    writeFileSync(join(dir, "push-alerts.json"), "{");
    expect(() => new PushService(dir).alertSwitches()).toThrow(/invalid push alerts file/);
  });
});

describe("a channel with several kinds in one send", () => {
  const entry = (source: string) => ({ at: "now", source, text: "x", sent: [], failed: [] });
  const channel = (outcomes: Record<string, "ok" | "none" | "throw">) => {
    const push = {
      subscriptionCount: () => 1,
      alertSwitches: () => ALL_ON,
      notifyAlert: async (kind: AlertKind) => {
        if (outcomes[kind] === "throw") throw new Error("down");
        return outcomes[kind] === "ok" ? { sent: 1, failed: 0 } : { sent: 0, failed: 1 };
      },
    };
    return pushAlertChannels(push, () => SUBJECT, kindOfWatcher)[0]!;
  };
  const both = { entries: [entry("Run a"), entry("Watcher ci")], digest: false };

  it("counts as sent when any kind went out, whichever order they fail in", async () => {
    await expect(channel({ runs: "ok", watchers: "none" }).send("t", both)).resolves.toBeUndefined();
    await expect(channel({ runs: "none", watchers: "ok" }).send("t", both)).resolves.toBeUndefined();
    await expect(channel({ runs: "ok", watchers: "throw" }).send("t", both)).resolves.toBeUndefined();
  });

  it("fails only when every kind failed", async () => {
    await expect(channel({ runs: "none", watchers: "none" }).send("t", both)).rejects.toThrow(/Web Push/);
    await expect(channel({ runs: "throw", watchers: "none" }).send("t", both)).rejects.toThrow(/Web Push/);
  });
});

describe("who gets alert pushes", () => {
  const ENDPOINT = "https://push.example.test/send/one";
  const subscription = { endpoint: ENDPOINT, keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" } };

  async function wired() {
    const config = normalizeConfig({ dataDir: tempDir() });
    const delivered: Buffer[] = [];
    const transport: PushTransport = async (_url, _address, _headers, body) => (delivered.push(body), 201);
    const push = new PushService(join(config.dataDir, "push"), { resolve: async () => ["93.184.216.34"], transport });
    const auth = new Auth(config.dataDir);
    const registry = new Registry(config, async () => []);
    const tasks = new TaskStore(registry, async () => "", null);
    const app = createApp(config, registry, tasks, auth, undefined, undefined, undefined, undefined, null, undefined, undefined, undefined, { push });
    const alerts = new Alerts(() => pushAlertChannels(push, () => SUBJECT, () => undefined));
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const named = auth.createToken("laptop").token;
    const subscribe = (token: string) => app.request("/api/push/subscribe", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(subscription) });
    const switches = (token: string, body?: unknown) => app.request("/api/push/alerts", { method: body === undefined ? "GET" : "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { alerts, delivered, owner, named, subscribe, switches };
  }

  it("never registers a named token's device, so it gets no run or watcher alerts", async () => {
    const { alerts, delivered, named, subscribe } = await wired();
    expect((await subscribe(named)).status).toBe(403);
    await alerts.raise("Run secret-run", "failed");
    await alerts.raise("Watcher ci", "build failing");
    expect(delivered).toEqual([]);
  });

  it("lets the owner turn a kind off, and nobody else", async () => {
    const { alerts, delivered, owner, named, subscribe, switches } = await wired();
    await subscribe(owner);
    expect((await switches(named)).status).toBe(403);
    expect((await switches(named, { runs: false })).status).toBe(403);
    expect(await (await switches(owner)).json()).toEqual(ALL_ON);
    expect(await (await switches(owner, { runs: false })).json()).toEqual({ ...ALL_ON, runs: false });
    expect((await switches(owner, { runs: 1 })).status).toBe(400);
    await alerts.raise("Run a", "failed");
    expect(delivered).toEqual([]);
    await alerts.raise("Watcher ci", "build failing");
    expect(delivered).toHaveLength(1);
  });

  it("sends to the owner's device through the server's own subscription store", async () => {
    const { alerts, delivered, owner, subscribe } = await wired();
    expect((await subscribe(owner)).status).toBe(200);
    await alerts.raise("Run secret-run", "failed with secret metrics");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.toString("latin1")).not.toContain("secret");
    expect(JSON.parse(decryptAsUserAgent(delivered[0]!))).toEqual({ title: "Run alert", alert: "runs" });
  });
});
