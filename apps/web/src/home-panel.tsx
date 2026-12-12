import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { call } from "./chat-lib";

/** The house: lights and the TV through Home Assistant, and YouTube on the Apple TV. */

interface Light {
  id: string;
  name: string;
  on: boolean;
  available: boolean;
  brightness: number | null;
  rgb: [number, number, number] | null;
}

interface Tv {
  id: string;
  name: string;
  on: boolean;
  source: string | null;
  sources: string[];
  volume: number | null;
}

interface Video {
  id: string;
  title: string;
  channel: string;
  duration: number | null;
  views: number | null;
  live: boolean;
  thumbnail: string;
}

const COLOURS: { name: string; rgb: [number, number, number] }[] = [
  { name: "Warm", rgb: [255, 170, 90] },
  { name: "White", rgb: [255, 240, 225] },
  { name: "Blue", rgb: [70, 140, 255] },
  { name: "Purple", rgb: [160, 32, 240] },
  { name: "Pink", rgb: [255, 80, 160] },
  { name: "Red", rgb: [255, 30, 30] },
  { name: "Green", rgb: [40, 220, 90] },
];

// Apps on the LG that are worth a button; HDMI inputs are always shown.
const TV_APPS = ["YouTube", "Netflix", "Disney+", "Amazon Prime Video", "BBC iPlayer", "Crunchyroll", "Live TV"];

const duration = (s: number | null) => {
  if (!s) return "";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(Math.round(s % 60)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

const rgbCss = (rgb: [number, number, number] | null) => (rgb ? `rgb(${rgb.join(",")})` : "var(--dim)");

export function HomePanel({ fail }: { fail: (e: unknown) => void }) {
  const [lights, setLights] = useState<Light[] | null>(null);
  const [tvs, setTvs] = useState<Tv[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saying, setSaying] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [videos, setVideos] = useState<Video[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    try {
      const s = await call<{ lights: Light[]; tvs: Tv[] }>("/api/home");
      setLights(s.lights);
      setTvs(s.tvs);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    call<{ playing: string | null }>("/api/tv/status").then((s) => setPlaying(s.playing), () => {});
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  const act = async (path: string, body: unknown) => {
    busy.current = true;
    try {
      await call(path, body);
    } catch (e) {
      fail(e);
    } finally {
      busy.current = false;
      void load();
    }
  };

  const setLight = (l: Light, change: Partial<{ on: boolean; brightness: number; rgb: [number, number, number] }>) => {
    setLights((ls) => ls?.map((x) => (x.id === l.id ? { ...x, ...change, on: change.on ?? true } : x)) ?? ls);
    void act("/api/home/light", { id: l.id, ...change });
  };

  const say = async (e: FormEvent) => {
    e.preventDefault();
    const text = saying.trim();
    if (!text) return;
    setSaid("…");
    try {
      const r = await call<{ said: string }>("/api/home/say", { text });
      setSaid(r.said || "Done.");
      setSaying("");
    } catch (err) {
      setSaid(err instanceof Error ? err.message : String(err));
    }
    void load();
  };

  const search = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    try {
      setVideos((await call<{ results: Video[] }>(`/api/tv/search?q=${encodeURIComponent(q)}`)).results);
    } catch (err) {
      fail(err);
    } finally {
      setSearching(false);
    }
  };

  const play = async (v: Video) => {
    setSending(v.id);
    try {
      const r = await call<{ playing: string }>("/api/tv/play", { url: `https://www.youtube.com/watch?v=${v.id}` });
      setPlaying(r.playing);
    } catch (err) {
      fail(err);
    } finally {
      setSending(null);
    }
  };

  const stop = () => call("/api/tv/stop", {}).then(() => setPlaying(null), fail);

  if (error && !lights) return <p className="notice">{error}</p>;
  if (!lights) return <p className="dim">Asking Home Assistant…</p>;

  return (
    <div className="home">
      <form className="home-say" onSubmit={say}>
        <input className="field" value={saying} onChange={(e) => setSaying(e.target.value)} placeholder="Tell the house: lights to 30%" aria-label="Command for the house" />
        <button className="primary" type="submit">Go</button>
      </form>
      {said && <p className="dim home-said">{said}</p>}

      <h3>Lights</h3>
      {lights.map((l) => (
        <div key={l.id} className={`home-card ${l.on ? "on" : ""}`}>
          <div className="home-row">
            <span className="home-dot" style={{ background: l.on ? rgbCss(l.rgb) : "transparent" }} />
            <strong>{l.name}</strong>
            {!l.available && <span className="dim">offline</span>}
            <button className={`home-switch ${l.on ? "on" : ""}`} disabled={!l.available} onClick={() => setLight(l, { on: !l.on })} aria-label={`${l.on ? "Turn off" : "Turn on"} ${l.name}`} aria-pressed={l.on}>
              <span />
            </button>
          </div>
          {l.on && (
            <>
              <input
                type="range"
                min={1}
                max={100}
                defaultValue={l.brightness ?? 100}
                key={`${l.id}-${l.brightness}`}
                onPointerUp={(e) => setLight(l, { brightness: Number((e.target as HTMLInputElement).value) })}
                onKeyUp={(e) => setLight(l, { brightness: Number((e.target as HTMLInputElement).value) })}
                aria-label={`${l.name} brightness`}
              />
              <div className="home-swatches">
                {COLOURS.map((c) => (
                  <button key={c.name} title={c.name} aria-label={`${l.name} ${c.name}`} style={{ background: rgbCss(c.rgb) }} onClick={() => setLight(l, { rgb: c.rgb })} />
                ))}
              </div>
            </>
          )}
        </div>
      ))}

      {tvs.map((tv) => (
        <div key={tv.id}>
          <h3>{tv.name.replace(/^LG webOS TV.*/, "TV")}</h3>
          <div className={`home-card ${tv.on ? "on" : ""}`}>
            <div className="home-row">
              <strong>{tv.on ? tv.source ?? "On" : "Off"}</strong>
              <button className={`home-switch ${tv.on ? "on" : ""}`} onClick={() => void act("/api/home/tv", { id: tv.id, on: !tv.on })} aria-label={tv.on ? "Turn the TV off" : "Turn the TV on"} aria-pressed={tv.on}>
                <span />
              </button>
            </div>
            {tv.on && (
              <>
                <div className="home-chips">
                  {tv.sources
                    .filter((s) => /^HDMI|^Ps4$|^Switch$/i.test(s) || TV_APPS.includes(s))
                    .map((s) => (
                      <button key={s} className={`chip ${tv.source === s ? "picked" : ""}`} onClick={() => void act("/api/home/tv", { id: tv.id, source: s })}>
                        {s === "HDMI 3" ? "Apple TV (HDMI 3)" : s}
                      </button>
                    ))}
                </div>
                {tv.volume !== null && (
                  <label className="home-volume">
                    <span className="dim">Volume</span>
                    <input type="range" min={0} max={100} defaultValue={tv.volume} key={`${tv.id}-${tv.volume}`} onPointerUp={(e) => void act("/api/home/tv", { id: tv.id, volume: Number((e.target as HTMLInputElement).value) })} aria-label="TV volume" />
                  </label>
                )}
              </>
            )}
          </div>
        </div>
      ))}

      <h3>YouTube on the Apple TV</h3>
      {playing && (
        <div className="home-card on home-row">
          <span className="home-dot live" />
          <span className="home-now">{playing}</span>
          <button onClick={stop}>Stop</button>
        </div>
      )}
      <form className="home-say" onSubmit={search}>
        <input className="field" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search YouTube" aria-label="Search YouTube" />
        <button className="primary" type="submit" disabled={searching}>{searching ? "…" : "Search"}</button>
      </form>
      {videos && !videos.length && <p className="dim">Nothing found.</p>}
      <div className="home-videos">
        {videos?.map((v) => (
          <button key={v.id} className={`home-video ${sending === v.id ? "sending" : ""}`} onClick={() => void play(v)}>
            <span className="home-thumb">
              <img src={v.thumbnail} alt="" loading="lazy" />
              <em>{v.live ? "LIVE" : duration(v.duration)}</em>
            </span>
            <span className="home-title">{v.title}</span>
            <span className="dim home-channel">{v.channel}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
