// The Cloudflare Worker "down-redirect", in front of the public pages. It runs at Cloudflare, so it still
// answers when everything here is off. Paste it into the Worker to update it. docs/HOSTING.md lists its routes.
//   roomofais.xyz/room and /status   sent on to where they run
//   a page that can't be reached     the maintenance page, which brings people back, or a short note if that is down too
const STATUS = "https://status.roomofais.xyz/";
const MAINTENANCE = "https://maintenance.roomofais.xyz/";
const SHORT = { "/room": "https://room.roomofais.xyz/", "/status": STATUS };
const MAIN = ["roomofais.xyz", "www.roomofais.xyz"]; // not network.roomofais.xyz, whose /room is Annex's sign-in
const isDown = (code) => code === 502 || code === 503 || code === 504 || (code >= 520 && code <= 530);
const NOTE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Back soon</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#09090a;color:#eee;font:18px/1.5 system-ui,sans-serif;text-align:center}main{padding:24px}h1{font-size:28px}</style>
<main><h1>We're down at the moment</h1><p>Room of AIs and Annex aren't reachable. Please try again in a few minutes.</p></main></html>`;
const to = (location) => new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });

async function reach(request, ms) {
  try {
    return await fetch(request, ms ? { signal: AbortSignal.timeout(ms), redirect: "manual" } : { redirect: "manual" });
  } catch {
    return null;
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const short = MAIN.includes(url.hostname) && SHORT[url.pathname.replace(/^(\/[^/]+)\/.*$/, "$1")];
    if (short) return to(short);
    const answer = await reach(request);
    if (answer && !isDown(answer.status)) return answer;
    if (request.method !== "GET" && request.method !== "HEAD") return answer ?? new Response("Down", { status: 503 });
    const page = await reach(MAINTENANCE, 4000);
    if (page && page.ok) return to(`${MAINTENANCE}?from=${encodeURIComponent(url.origin + url.pathname)}`);
    return new Response(NOTE, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "120" } });
  },
};
