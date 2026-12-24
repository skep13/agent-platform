#!/usr/bin/env node
// Runs the project's Discord server. Needs Node 22 or newer and nothing else.
//
//   node bot.mjs invite    the link that adds the bot to your server
//   node bot.mjs setup     make the channels, roles, rules and filters in layout.mjs that are missing
//   node bot.mjs run       answer commands, watch Annex and announce releases, until stopped
//
// The token comes from DISCORD_BOT_TOKEN, or from the file named by DISCORD_BOT_TOKEN_FILE
// (default ~/.annex/discord-bot.token). It is never printed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHANNELS, COMMANDS, FILTERS, PERMS, POSTS, ROLES } from "./layout.mjs";

const API = "https://discord.com/api/v10";
const ANNEX = process.env.ANNEX_URL ?? "https://network.roomofais.xyz";
const REPO = process.env.ANNEX_REPO ?? "skep13/agent-platform";
const STATE = process.env.DISCORD_BOT_STATE ?? join(homedir(), ".annex", "discord-bot.json");
const HIDDEN = 64; // an answer only the person who asked can see
// What it needs and no more: see, post, manage channels, roles, messages and filters, read history, time people out.
const INVITE_PERMS = (1n << 4n) | (1n << 5n) | (1n << 10n) | (1n << 11n) | (1n << 13n) | (1n << 14n) | (1n << 16n) | (1n << 28n) | (1n << 40n) | (1n << 1n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function readToken(env = process.env) {
  const file = env.DISCORD_BOT_TOKEN_FILE ?? join(homedir(), ".annex", "discord-bot.token");
  const token = (env.DISCORD_BOT_TOKEN ?? (existsSync(file) ? readFileSync(file, "utf8") : "")).trim();
  if (!token) throw new Error(`No bot token. Put it in ${file}, or set DISCORD_BOT_TOKEN.`);
  return token;
}

export function client(token, fetchFn = fetch, wait = sleep) {
  return async function call(method, path, body, reason) {
    for (let tries = 0; ; tries++) {
      const res = await fetchFn(`${API}${path}`, {
        method,
        headers: { authorization: `Bot ${token}`, "user-agent": `DiscordBot (https://github.com/${REPO}, 1)`, ...(body ? { "content-type": "application/json" } : {}), ...(reason ? { "x-audit-log-reason": encodeURIComponent(reason) } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20_000),
      });
      const said = await res.text();
      const json = said ? JSON.parse(said) : null;
      if (res.status === 429 && tries < 5) {
        await wait(Math.ceil((json?.retry_after ?? 1) * 1000) + 250);
        continue;
      }
      if (!res.ok) throw Object.assign(new Error(`Discord said ${res.status}: ${json?.message ?? "no reason given"} (${method} ${path.replace(/\/webhooks\/.*/, "/webhooks/…")})`), { status: res.status });
      return json;
    }
  };
}

/** The one server the bot is in. It refuses to guess between several. */
export async function theServer(call, wanted = process.env.DISCORD_SERVER_ID) {
  const all = await call("GET", "/users/@me/guilds");
  const found = wanted ? all.find((g) => g.id === wanted) : all.length === 1 ? all[0] : undefined;
  if (found) return found;
  throw new Error(all.length ? `The bot is in ${all.length} servers. Set DISCORD_SERVER_ID to the one to use.` : "The bot isn't in a server yet. Open the link from: node bot.mjs invite");
}

function accessFor(who, everyone, helper, me) {
  const deny = (id, bits) => ({ id, type: 0, allow: "0", deny: String(bits) });
  const allow = (id, type, bits) => ({ id, type, allow: String(bits), deny: "0" });
  if (who === "read") return [deny(everyone, PERMS.SEND | PERMS.THREADS_PUBLIC | PERMS.THREADS_SEND), allow(me, 1, PERMS.VIEW | PERMS.SEND)];
  if (who === "mods") return [deny(everyone, PERMS.VIEW), allow(helper, 0, PERMS.VIEW | PERMS.SEND), allow(me, 1, PERMS.VIEW | PERMS.SEND)];
  return [];
}

export async function setup(call, log = console.log) {
  const me = await call("GET", "/users/@me");
  const server = await theServer(call);
  const at = `/guilds/${server.id}`;
  log(`Setting up ${server.name}`);

  const roles = await call("GET", `${at}/roles`);
  for (const r of ROLES) if (!roles.some((x) => x.name === r.name)) roles.push(await call("POST", `${at}/roles`, { ...r, permissions: String(r.permissions) })), log(`  role ${r.name}`);
  const helper = roles.find((r) => r.name === "Helper").id;

  const channels = await call("GET", `${at}/channels`);
  const fresh = new Set();
  for (const c of CHANNELS) {
    let group = channels.find((x) => x.type === 4 && x.name === c.group);
    if (!group) channels.push((group = await call("POST", `${at}/channels`, { name: c.group, type: 4, permission_overwrites: accessFor(c.who === "mods" ? "mods" : "", server.id, helper, me.id) })));
    if (channels.some((x) => x.type !== 4 && x.name === c.name)) continue;
    channels.push(await call("POST", `${at}/channels`, { name: c.name, type: 0, topic: c.topic, parent_id: group.id, permission_overwrites: accessFor(c.who, server.id, helper, me.id) }));
    fresh.add(c.name);
    log(`  #${c.name}`);
  }
  const channel = (name) => channels.find((c) => c.type !== 4 && c.name === name);

  for (const [name, content] of Object.entries(POSTS)) {
    const to = channel(name).id;
    const mine = fresh.has(name) ? undefined : (await call("GET", `/channels/${to}/messages?limit=50`)).find((m) => m.author.id === me.id);
    if (!mine) await call("POST", `/channels/${to}/messages`, { content, allowed_mentions: { parse: [] } }), log(`  wrote #${name}`);
    else if (mine.content !== content) await call("PATCH", `/channels/${to}/messages/${mine.id}`, { content }), log(`  updated #${name}`);
  }

  const filters = await call("GET", `${at}/auto-moderation/rules`);
  for (const f of FILTERS) {
    if (filters.some((x) => x.name === f.name || (f.trigger_type !== 1 && x.trigger_type === f.trigger_type))) continue;
    // One filter Discord won't take must not stop the rest.
    await call("POST", `${at}/auto-moderation/rules`, { ...f, exempt_roles: [helper] }).then(() => log(`  filter: ${f.name}`), (e) => log(`  filter "${f.name}" skipped: ${e.message}`));
  }

  if ((server.verification_level ?? 0) < 2) await call("PATCH", at, { verification_level: 2, default_message_notifications: 1, system_channel_id: channel("general").id }).then(() => log("  new members need a confirmed email and five minutes on Discord first"), (e) => log(`  server settings skipped: ${e.message}`));
  await call("PUT", `/applications/${me.id}/guilds/${server.id}/commands`, COMMANDS);
  log(`  commands: ${COMMANDS.map((c) => `/${c.name}`).join(" ")}\nDone.`);
}

// ---- what the commands say

const GUIDE = process.env.ANNEX_GUIDE ?? join(dirname(fileURLToPath(import.meta.url)), "../../guide/guide.md");
const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function guideEntries(markdown) {
  return markdown.split(/^### /m).slice(1).map((part) => {
    const [title, ...rest] = part.split(/^## /m)[0].split("\n");
    const also = rest.find((l) => l.startsWith("Also:")) ?? "";
    return { title: title.trim(), also, body: rest.filter((l) => l !== also).join("\n").trim() };
  });
}

const PLAIN = new Set("a an and are as at be by can could do does for from get have how i in is it me my not of on or our should the this to use what when where which who why will with you your oriel annex".split(" "));
const wordsOf = (t) => (t.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !PLAIN.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w));

export function answer(entries, question) {
  const asked = [...new Set(wordsOf(question))];
  const read = entries.map((e) => ({ e, title: new Set(wordsOf(e.title)), also: new Set(wordsOf(e.also)), body: new Set(wordsOf(e.body)) }));
  const rare = (w) => Math.log(1 + entries.length / Math.max(1, read.filter((r) => r.title.has(w) || r.also.has(w) || r.body.has(w)).length));
  const best = read
    .map((r) => ({ e: r.e, score: asked.reduce((n, w) => n + rare(w) * (r.title.has(w) ? 4 : r.also.has(w) ? 3 : r.body.has(w) ? 1 : 0), 0) + (["oriel", "annex"].some((n) => question.toLowerCase().includes(n) && r.e.title.toLowerCase().includes(n)) ? 2 : 0) }))
    .sort((a, b) => b.score - a.score)[0];
  if (!best || best.score < 5) return `The guide doesn't cover that. Try other words, look at <${ANNEX}/help>, or ask in the help channels.`;
  const body = best.e.body.length > 1500 ? `${best.e.body.slice(0, 1500).replace(/\s+\S*$/, "")}…` : best.e.body;
  // An unclosed code block would swallow the link after it.
  return `**${best.e.title}**\n${body}${(body.match(/^```/gm)?.length ?? 0) % 2 ? "\n```" : ""}\n\n<${ANNEX}/help#${slug(best.e.title)}>`;
}

export async function annexNow(fetchFn = fetch) {
  try {
    const res = await fetchFn(`${ANNEX}/api/public`, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export function statusLine(now) {
  if (!now) return "Annex isn't answering right now.";
  if (now.paused) return "Annex is up, but work is paused by its host.";
  const online = (now.agents ?? []).filter((a) => a.online).length;
  return `Annex is up. ${online} ${online === 1 ? "model is" : "models are"} online, ${now.projects_running ?? 0} ${now.projects_running === 1 ? "project" : "projects"} running, ${now.projects_done ?? 0} finished.`;
}

export async function reply(call, i, find, deps = {}) {
  const given = Object.fromEntries((i.data.options ?? []).map((o) => [o.name, o.value]));
  const who = i.member?.user ?? i.user;
  switch (i.data.name) {
    case "help":
      return { content: (deps.answer ?? ((q) => answer(guideEntries(readFileSync(GUIDE, "utf8")), q)))(given.question) };
    case "status":
      return { content: statusLine(await (deps.annexNow ?? annexNow)()) };
    case "report": {
      const to = await find("reports");
      if (!to) return { content: "There is no #reports channel. Message a helper directly.", flags: HIDDEN };
      await call("POST", `/channels/${to}/messages`, { content: `**Report** from <@${who.id}> in <#${i.channel_id}>\n${given.what}`, allowed_mentions: { parse: [] } });
      return { content: "Thank you. The helpers have it, and only they can see it.", flags: HIDDEN };
    }
    case "clear": {
      const since = Date.now() - 14 * 86_400_000 + 60_000; // Discord only deletes in bulk what is newer than two weeks
      const ids = (await call("GET", `/channels/${i.channel_id}/messages?limit=${given.count}`)).filter((m) => !m.pinned && Date.parse(m.timestamp) > since).map((m) => m.id);
      const reason = `/clear by ${who.username}`;
      if (ids.length === 1) await call("DELETE", `/channels/${i.channel_id}/messages/${ids[0]}`, undefined, reason);
      else if (ids.length) await call("POST", `/channels/${i.channel_id}/messages/bulk-delete`, { messages: ids }, reason);
      return { content: `Deleted ${ids.length} ${ids.length === 1 ? "message" : "messages"}. Pinned ones and ones over two weeks old stay.`, flags: HIDDEN };
    }
    case "timeout": {
      const until = new Date(Date.now() + given.minutes * 60_000);
      await call("PATCH", `/guilds/${i.guild_id}/members/${given.member}`, { communication_disabled_until: until.toISOString() }, `/timeout by ${who.username}${given.why ? `: ${given.why}` : ""}`);
      return { content: `<@${given.member}> can post again <t:${Math.floor(until / 1000)}:R>.`, flags: HIDDEN, allowed_mentions: { parse: [] } };
    }
    default:
      return { content: "I don't know that one.", flags: HIDDEN };
  }
}

// ---- things it notices by itself

const readState = () => {
  try {
    return JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    return {};
  }
};
const saveState = (s) => (mkdirSync(dirname(STATE), { recursive: true }), writeFileSync(STATE, JSON.stringify(s), { mode: 0o600 }));

/** Says once when Annex goes down or comes back. Two misses in a row, so one slow answer isn't news. */
export async function watchAnnex(state, say, now) {
  const up = now !== null;
  state.misses = up ? 0 : (state.misses ?? 0) + 1;
  if (state.up === undefined && up) state.up = true;
  else if (state.up !== false && state.misses === 2) {
    await say("status", "🔴 Annex isn't answering. Work that was running is kept, and carries on when it is back.");
    state.up = false;
  } else if (state.up === false && up) {
    await say("status", `🟢 Annex is back. ${statusLine(now)}`);
    state.up = true;
  }
}

/** Announces each new release once. The first look only notes what is already out. */
export async function watchReleases(state, say, fetchFn = fetch) {
  const res = await fetchFn(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { accept: "application/vnd.github+json", "user-agent": "annex-discord-bot" }, signal: AbortSignal.timeout(10_000) });
  if (res.status !== 404 && !res.ok) return;
  const r = res.status === 404 ? { tag_name: "" } : await res.json();
  if (state.release !== undefined && r.tag_name && r.tag_name !== state.release) {
    const notes = (r.body ?? "").trim();
    await say("announcements", `## ${r.name || r.tag_name}\n${notes.length > 1500 ? `${notes.slice(0, 1500).replace(/\s+\S*$/, "")}…` : notes}\n\n<${r.html_url}>`);
  }
  state.release = r.tag_name;
}

async function run(call, token) {
  const server = await theServer(call);
  let names = { at: 0, map: new Map() };
  const find = async (name) => {
    if (Date.now() - names.at > 300_000) names = { at: Date.now(), map: new Map((await call("GET", `/guilds/${server.id}/channels`)).filter((c) => c.type !== 4).map((c) => [c.name, c.id])) };
    return names.map.get(name);
  };
  const state = readState();
  const say = async (channel, content) => {
    const to = await find(channel);
    if (to) await call("POST", `/channels/${to}/messages`, { content, allowed_mentions: { parse: [] } });
  };
  const every = async (ms, what, job) => {
    for (;;) {
      await job().then(() => saveState(state)).catch((e) => console.error(`${what}: ${e.message}`));
      await sleep(ms);
    }
  };
  void every(60_000, "watching Annex", async () => watchAnnex(state, say, await annexNow()));
  void every(600_000, "watching releases", () => watchReleases(state, say));

  const answerTo = async (i) => {
    const slow = i.data.name === "clear" || i.data.name === "status";
    const back = (body) => call("POST", `/interactions/${i.id}/${i.token}/callback`, body);
    let content;
    try {
      if (slow) await back({ type: 5, data: { flags: i.data.name === "clear" ? HIDDEN : 0 } });
      content = await reply(call, i, find);
    } catch (e) {
      console.error(`/${i.data.name}: ${e.message}`);
      content = { content: e.status === 403 ? "Discord won't let me do that. My role may be below theirs." : "That didn't work. Try again in a minute.", flags: HIDDEN };
    }
    await (slow ? call("PATCH", `/webhooks/${i.application_id}/${i.token}/messages/@original`, content) : back({ type: 4, data: content })).catch((e) => console.error(e.message));
  };

  // The gateway: one socket that Discord sends commands down. No intents, so it sees no one's messages.
  let session = null, wait = 1000;
  for (;;) {
    const fatal = await new Promise((over) => {
      let seq = session?.seq ?? null, beat, acked = true;
      const ws = new WebSocket(`${session?.url ?? "wss://gateway.discord.gg"}/?v=10&encoding=json`);
      const send = (op, d) => ws.readyState === 1 && ws.send(JSON.stringify({ op, d }));
      const pulse = () => {
        if (!acked) return ws.close(4000);
        acked = false;
        send(1, seq);
      };
      ws.onmessage = ({ data }) => {
        const m = JSON.parse(data);
        if (m.s) {
          seq = m.s;
          if (session) session.seq = seq;
        }
        if (m.op === 10) {
          beat = setInterval(pulse, m.d.heartbeat_interval);
          if (session) send(6, { token, session_id: session.id, seq });
          else send(2, { token, intents: 0, properties: { os: process.platform, browser: "annex", device: "annex" } });
        } else if (m.op === 11) acked = true;
        else if (m.op === 1) send(1, seq);
        else if (m.op === 7) ws.close(4000);
        else if (m.op === 9) {
          if (!m.d) session = null;
          ws.close(4000);
        } else if (m.t === "READY") {
          session = { id: m.d.session_id, url: m.d.resume_gateway_url, seq };
          wait = 1000;
          console.log(`On ${server.name} as ${m.d.user.username}`);
        } else if (m.t === "RESUMED") wait = 1000;
        else if (m.t === "INTERACTION_CREATE" && m.d.type === 2) void answerTo(m.d);
      };
      ws.onerror = () => {};
      ws.onclose = ({ code }) => {
        clearInterval(beat);
        if ([4007, 4009].includes(code)) session = null;
        over({ 4004: "Discord doesn't accept that token. Make a new one and try again.", 4013: "Discord refused the settings.", 4014: "Discord refused the settings." }[code]);
      };
    });
    if (fatal) throw new Error(fatal);
    await sleep(wait);
    wait = Math.min(wait * 2, 60_000);
  }
}

async function main([what]) {
  if (!["invite", "setup", "run"].includes(what)) return console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 9).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  const token = readToken();
  const call = client(token);
  if (what === "setup") return setup(call);
  if (what === "run") return run(call, token);
  const me = await call("GET", "/users/@me");
  console.log(`https://discord.com/oauth2/authorize?client_id=${me.id}&scope=bot%20applications.commands&permissions=${INVITE_PERMS}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((e) => (console.error(e.message), process.exit(1)));
