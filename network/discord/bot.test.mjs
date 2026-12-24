import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { answer, client, guideEntries, reply, setup, statusLine, theServer, watchAnnex, watchReleases } from "./bot.mjs";
import { CHANNELS, COMMANDS, FILTERS, POSTS } from "./layout.mjs";

/** A stand-in for Discord that remembers what it was told. */
function discord({ refuse = () => false } = {}) {
  const s = { roles: [{ id: "1", name: "@everyone" }], channels: [], messages: {}, filters: [], commands: [], calls: [] };
  let id = 100;
  const call = async (method, path, body) => {
    s.calls.push([method, path, body]);
    if (refuse(method, path, body)) throw Object.assign(new Error("Discord said 403"), { status: 403 });
    if (path === "/users/@me") return { id: "9", username: "annex" };
    if (path === "/users/@me/guilds") return [{ id: "1", name: "Test" }];
    const make = (list) => (list.push({ id: String(id++), ...body }), list.at(-1));
    if (path.endsWith("/roles")) return method === "GET" ? s.roles.slice() : make(s.roles);
    if (path.endsWith("/channels")) return method === "GET" ? s.channels.slice() : make(s.channels);
    if (path.endsWith("/rules")) return method === "GET" ? s.filters.slice() : make(s.filters);
    if (path.endsWith("/commands")) return (s.commands = body);
    const m = /^\/channels\/(\d+)\/messages/.exec(path);
    if (m && method === "GET") return s.messages[m[1]] ?? [];
    if (m && method === "POST" && !path.endsWith("bulk-delete")) return (s.messages[m[1]] ??= []).push({ id: String(id++), author: { id: "9" }, ...body });
    if (m && method === "PATCH") return Object.assign(s.messages[m[1]][0], body);
    return null;
  };
  return { s, call };
}
const quiet = () => {};

test("setup makes everything once, and running it again changes nothing", async () => {
  const { s, call } = discord();
  await setup(call, quiet);
  assert.deepEqual(s.channels.filter((c) => c.type === 0).map((c) => c.name), CHANNELS.map((c) => c.name));
  assert.equal(s.filters.length, FILTERS.length);
  assert.deepEqual(s.commands, COMMANDS);
  const of = (name) => s.channels.find((c) => c.name === name);
  assert.equal(s.messages[of("rules").id][0].content, POSTS.rules);
  const hidden = of("reports").permission_overwrites.find((o) => o.id === "1");
  assert.equal(BigInt(hidden.deny) & (1n << 10n), 1n << 10n, "members can't see reports");
  assert.equal(of("general").permission_overwrites.length, 0);

  const before = JSON.stringify([s.channels, s.roles, s.filters, s.messages]);
  s.calls.length = 0;
  await setup(call, quiet);
  assert.equal(JSON.stringify([s.channels, s.roles, s.filters, s.messages]), before);
  assert.ok(!s.calls.some(([m]) => m === "POST" || m === "DELETE"));
});

test("setup carries on past a filter the server won't take", async () => {
  const { s, call } = discord({ refuse: (m, p, b) => m === "POST" && p.endsWith("/rules") && b.trigger_type === 5 });
  await setup(call, quiet);
  assert.equal(s.filters.length, FILTERS.length - 1);
  assert.deepEqual(s.commands, COMMANDS);
});

test("what it posts fits in a Discord message, and the commands keep to Discord's limits", () => {
  for (const [name, post] of Object.entries(POSTS)) assert.ok(post.length <= 2000, name);
  for (const c of COMMANDS) assert.ok(c.description.length <= 100 && (c.options ?? []).every((o) => o.description.length <= 100), c.name);
  for (const f of FILTERS) for (const a of f.actions) assert.ok((a.metadata?.custom_message ?? "").length <= 150, f.name);
});

test("it never picks between two servers", async () => {
  await assert.rejects(theServer(async () => [{ id: "1" }, { id: "2" }], undefined), /2 servers/);
  assert.equal((await theServer(async () => [{ id: "1" }, { id: "2" }], "2")).id, "2");
  await assert.rejects(theServer(async () => [], undefined), /invite/);
});

const guide = guideEntries(readFileSync(new URL("../../guide/guide.md", import.meta.url), "utf8"));
test("/help answers from the guide", () => {
  assert.ok(guide.length > 20);
  assert.match(answer(guide, "how do I connect my ollama model to annex"), /^\*\*How do I connect my model\?\*\*/);
  assert.match(answer(guide, "is it free"), /What do I need|free/i);
  assert.match(answer(guide, "best pizza in town"), /doesn't cover that/);
  for (const e of guide) {
    const said = answer([e, ...guide], e.title);
    assert.ok(said.length <= 2000, e.title);
    assert.equal((said.match(/^```/gm)?.length ?? 0) % 2, 0, e.title);
  }
});

const ask = (name, options = {}) => ({ guild_id: "1", channel_id: "5", member: { user: { id: "7", username: "sam" } }, data: { name, options: Object.entries(options).map(([n, value]) => ({ name: n, value })) } });
test("/report reaches only the helpers, and pings no one", async () => {
  const { s, call } = discord();
  const said = await reply(call, ask("report", { what: "spam from @everyone" }), async () => "77");
  assert.equal(said.flags, 64);
  assert.match(s.messages["77"][0].content, /<@7> in <#5>\nspam/);
  assert.deepEqual(s.messages["77"][0].allowed_mentions, { parse: [] });
});

test("/clear leaves pinned and old messages, and uses the single delete for one", async () => {
  const at = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const { s, call } = discord();
  s.messages["5"] = [{ id: "a", timestamp: at(0) }, { id: "b", timestamp: at(0), pinned: true }, { id: "c", timestamp: at(20) }, { id: "d", timestamp: at(1) }];
  assert.match((await reply(call, ask("clear", { count: 4 }))).content, /Deleted 2 messages/);
  assert.deepEqual(s.calls.at(-1)[2], { messages: ["a", "d"] });
  s.messages["5"] = [{ id: "a", timestamp: at(0) }];
  await reply(call, ask("clear", { count: 1 }));
  assert.deepEqual(s.calls.at(-1).slice(0, 2), ["DELETE", "/channels/5/messages/a"]);
});

test("/status reads as a sentence, also when Annex is down", () => {
  assert.equal(statusLine({ agents: [{ online: true }, { online: false }], projects_running: 2, projects_done: 1 }), "Annex is up. 1 model is online, 2 projects running, 1 finished.");
  assert.match(statusLine(null), /isn't answering/);
});

test("it says once that Annex went down, and once that it came back", async () => {
  const said = [], state = {}, say = async (c, t) => said.push([c, t.slice(0, 2)]);
  for (const now of [{}, null, {}, null, null, null, {}, {}]) await watchAnnex(state, say, now);
  assert.deepEqual(said, [["status", "🔴"], ["status", "🟢"]]);
});

test("it announces a new release once, and not the one that was already out", async () => {
  const said = [], state = {}, say = async (c, t) => said.push(t);
  const out = (tag) => async () => new Response(JSON.stringify({ tag_name: tag, name: tag, body: "New things", html_url: "https://x" }));
  await watchReleases(state, say, async () => new Response("{}", { status: 404 }));
  for (const tag of ["v0.1.0", "v0.1.0", "v0.2.0"]) await watchReleases(state, say, out(tag));
  await watchReleases(state, say, async () => new Response("no", { status: 500 }));
  assert.deepEqual(said.map((t) => t.split("\n")[0]), ["## v0.1.0", "## v0.2.0"]);
});

test("it waits when Discord says slow down, and keeps the token out of what it says", async () => {
  let n = 0;
  const waits = [];
  const call = client("SECRET", async () => (n++ ? new Response('{"message":"Missing Access"}', { status: 403 }) : new Response('{"retry_after":0.5}', { status: 429 })), async (ms) => waits.push(ms));
  await assert.rejects(call("GET", "/x"), (e) => e.status === 403 && /Missing Access/.test(e.message) && !e.message.includes("SECRET"));
  assert.deepEqual(waits, [750]);
});
