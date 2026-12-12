import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The house, for the app's Home panel: lights and the TV through Home Assistant, and YouTube
 * on the Apple TV through atv-cast on lab1. The keys stay here, read from files in ~/.annex;
 * the page only ever talks to this core.
 */

export class HomeError extends Error {}

export interface HomeSettings {
  haUrl: string;
  tvUrl: string;
  haTokenFile: string;
  tvTokenFile: string;
}

export const homeSettings = (home: string, env: NodeJS.ProcessEnv = process.env): HomeSettings => ({
  haUrl: (env.ANNEX_HA_URL ?? "http://192.168.1.234").replace(/\/$/, ""),
  tvUrl: (env.ANNEX_TV_URL ?? "http://192.168.1.65:8790").replace(/\/$/, ""),
  haTokenFile: join(home, "homeassistant-token"),
  tvTokenFile: join(home, "atv-cast-token"),
});

const key = (file: string, what: string): string => {
  if (!existsSync(file)) throw new HomeError(`${what} isn't set up: ${file} is missing.`);
  return readFileSync(file, "utf8").trim();
};

async function request(base: string, token: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new HomeError(`${new URL(base).host} isn't answering (${(e as Error).name}).`);
  }
  const data = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if (!res.ok) throw new HomeError(data?.error ?? data?.message ?? `HTTP ${res.status}`);
  return data;
}

interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
}

export interface Light {
  id: string;
  name: string;
  on: boolean;
  available: boolean;
  brightness: number | null;
  rgb: [number, number, number] | null;
}

export interface Tv {
  id: string;
  name: string;
  on: boolean;
  source: string | null;
  sources: string[];
  volume: number | null;
}

export class Home {
  constructor(private readonly s: HomeSettings) {}

  private ha(path: string, body?: unknown) {
    return request(this.s.haUrl, key(this.s.haTokenFile, "Home Assistant"), path, body);
  }

  private tv(path: string, body?: unknown, timeoutMs?: number) {
    return request(this.s.tvUrl, key(this.s.tvTokenFile, "The Apple TV service"), path, body, timeoutMs);
  }

  async state(): Promise<{ lights: Light[]; tvs: Tv[] }> {
    const states = (await this.ha("/api/states")) as HaState[];
    const name = (s: HaState) => String(s.attributes.friendly_name ?? s.entity_id);
    const lights = states
      .filter((s) => s.entity_id.startsWith("light."))
      .map((s) => ({
        id: s.entity_id,
        name: name(s),
        on: s.state === "on",
        available: s.state !== "unavailable",
        brightness: typeof s.attributes.brightness === "number" ? Math.round((s.attributes.brightness as number) / 2.55) : null,
        rgb: Array.isArray(s.attributes.rgb_color) ? (s.attributes.rgb_color as [number, number, number]) : null,
      }));
    const tvs = states
      .filter((s) => s.entity_id.startsWith("media_player.") && /tv|webos/i.test(s.entity_id + name(s)))
      .map((s) => ({
        id: s.entity_id,
        name: name(s),
        on: s.state === "on" || s.state === "playing" || s.state === "paused" || s.state === "idle",
        source: typeof s.attributes.source === "string" ? s.attributes.source : null,
        sources: Array.isArray(s.attributes.source_list) ? (s.attributes.source_list as string[]) : [],
        volume: typeof s.attributes.volume_level === "number" ? Math.round((s.attributes.volume_level as number) * 100) : null,
      }));
    return { lights, tvs };
  }

  async light(id: string, change: { on?: boolean; brightness?: number; rgb?: [number, number, number] }): Promise<void> {
    if (!/^light\.[a-z0-9_]+$/.test(id)) throw new HomeError("That isn't a light.");
    if (change.on === false) {
      await this.ha("/api/services/light/turn_off", { entity_id: id });
      return;
    }
    const data: Record<string, unknown> = { entity_id: id };
    if (typeof change.brightness === "number") data.brightness_pct = Math.max(1, Math.min(100, Math.round(change.brightness)));
    if (Array.isArray(change.rgb) && change.rgb.length === 3) data.rgb_color = change.rgb.map((n) => Math.max(0, Math.min(255, Math.round(n))));
    await this.ha("/api/services/light/turn_on", data);
  }

  async tvControl(id: string, change: { on?: boolean; source?: string; volume?: number }): Promise<void> {
    if (!/^media_player\.[a-z0-9_]+$/.test(id)) throw new HomeError("That isn't a TV.");
    if (change.on === false) return void (await this.ha("/api/services/media_player/turn_off", { entity_id: id }));
    if (change.on === true) await this.ha("/api/services/media_player/turn_on", { entity_id: id });
    if (typeof change.source === "string") await this.ha("/api/services/media_player/select_source", { entity_id: id, source: change.source });
    if (typeof change.volume === "number")
      await this.ha("/api/services/media_player/volume_set", { entity_id: id, volume_level: Math.max(0, Math.min(100, change.volume)) / 100 });
  }

  /** Free text, the way you'd say it: Home Assistant's own assistant carries it out. */
  async say(text: string): Promise<string> {
    const out = (await this.ha("/api/conversation/process", { text, language: "en", agent_id: "conversation.home_assistant" })) as {
      response?: { response_type?: string; speech?: { plain?: { speech?: string } } };
    };
    const said = out.response?.speech?.plain?.speech ?? "";
    if (out.response?.response_type === "error") throw new HomeError(said || "Home Assistant didn't understand that.");
    return said;
  }

  tvSearch(q: string) {
    return this.tv(`/search?q=${encodeURIComponent(q)}`, undefined, 60_000);
  }

  tvPlay(target: { url?: string; query?: string }) {
    return this.tv("/play", target, 90_000);
  }

  tvStop() {
    return this.tv("/stop", {});
  }

  tvStatus() {
    return this.tv("/status");
  }
}
