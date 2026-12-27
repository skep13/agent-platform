import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { chatSystemPrompt } from "../src/chat.js";
import { normalizeConfig } from "../src/config.js";
import { cleanAgentName, Look, MAX_AGENT_NAME, MAX_LOOK_BYTES, pageWithLook } from "../src/look.js";
import { logoArt } from "../src/look-art.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { splashLines } from "../src/splash.js";
import { TaskStore } from "../src/tasks.js";

const tmp = () => mkdtempSync(join(tmpdir(), "annex-look-"));

const chunk = (kind: string, data: Uint8Array): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(kind), data, Buffer.alloc(4)]);
};
/** A PNG of one colour, with transparency. `filter` 1 stores each pixel as its difference from the one before. */
function png(width: number, height: number, rgba = [200, 40, 90, 255], filter = 0): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const row = [filter, ...Array.from({ length: width }, (_, x) => (filter && x ? [0, 0, 0, 0] : rgba)).flat()];
  const rows = Buffer.from(Array.from({ length: height }, () => row).flat());
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
/** Only the header, which is all that says how large an image is. */
const claims = (width: number, height: number) => {
  const file = png(1, 1);
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  return file;
};
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe("what the owner made of their agent", () => {
  it("keeps a name and images, also after a restart", () => {
    const home = tmp();
    const look = new Look(home);
    expect(look.view()).toEqual({ name: "Oriel", defaultName: "Oriel", picture: null, logo: null });
    look.setName("  Wren \n Two ");
    look.setImage("picture", png(4, 4));
    look.setImage("logo", png(8, 6));
    const again = new Look(home);
    expect(again.view()).toEqual(look.view());
    expect(again.name).toBe("Wren Two");
    expect(again.view().picture).toMatch(/^\/api\/look\/picture\?v=[0-9a-f]{16}$/);
    expect(again.image("logo")).toMatchObject({ type: "image/png", width: 8, height: 6 });
  });

  it("goes back one thing at a time or all at once, and deletes the images", () => {
    const home = tmp();
    const look = new Look(home, "Kestrel");
    look.setName("Wren");
    look.setImage("picture", png(4, 4));
    look.setImage("logo", png(4, 4, [1, 2, 3, 255]));
    look.setImage("logo", png(4, 4, [9, 9, 9, 255]));
    expect(readdirSync(join(home, "look"))).toHaveLength(2); // the first logo went when the second came
    look.reset("picture");
    expect(look.view()).toMatchObject({ name: "Wren", picture: null });
    expect(look.view().logo).not.toBeNull();
    look.reset();
    expect(look.view()).toEqual({ name: "Kestrel", defaultName: "Kestrel", picture: null, logo: null });
    expect(readdirSync(join(home, "look"))).toEqual([]);
    expect(new Look(home).name).toBe("Oriel");
  });

  it("follows brand.name again once the name is emptied or set to it", () => {
    const home = tmp();
    const look = new Look(home, "Kestrel");
    for (const back of ["", "Kestrel"]) {
      look.setName("Wren");
      look.setName(back);
      expect(new Look(home, "Merlin").name).toBe("Merlin");
    }
  });

  it("starts afresh from a damaged file, and never reads a path out of one", () => {
    for (const text of ["{", '{"name":7}', '{"logo":{"id":"../../../etc/hosts","type":"image/png","width":1,"height":1}}', '{"logo":{"id":"0123456789abcdef","type":"text/html","width":1,"height":1}}']) {
      const home = tmp();
      writeFileSync(join(home, "look.json"), text);
      const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect(new Look(home).view()).toMatchObject({ name: "Oriel", logo: null });
      quiet.mockRestore();
      expect(existsSync(join(home, "look.json.unreadable"))).toBe(true);
    }
  });

  it("shows the default when an image is gone from the disk", () => {
    const home = tmp();
    const look = new Look(home);
    look.setImage("logo", png(4, 4));
    rmSync(join(home, "look"), { recursive: true });
    expect(look.image("logo")).toBeNull();
    expect(look.art()).toBeUndefined();
  });
});

describe("names", () => {
  it("takes other scripts and emoji", () => {
    for (const name of ["Zoë", "さくら", "Wren 🐦", "👩‍🚀", "R2-D2", "O'Malley"]) expect(cleanAgentName(name)).toBe(name.normalize("NFC"));
  });

  it("refuses what can't be shown, and one that is too long", () => {
    for (const name of ["a\u0007b", "\u001b[31mred", "abc\u202Edef", "\u200b", "\u200d", 7, null, undefined]) expect(() => cleanAgentName(name), JSON.stringify(name)).toThrow();
    expect(cleanAgentName("🐦".repeat(MAX_AGENT_NAME))).toHaveLength(MAX_AGENT_NAME * 2);
    expect(() => cleanAgentName("x".repeat(MAX_AGENT_NAME + 1))).toThrow(/32 characters/);
  });

  it("reaches the agent, which is also told what the app is called", () => {
    const root = tmp();
    const prompt = chatSystemPrompt("build", root, true, "Wren");
    expect(prompt).toMatch(/^You are Wren, /);
    expect(prompt).toContain('"Wren" is the name your owner gave you');
    expect(prompt).toContain("called Oriel");
    expect(chatSystemPrompt("build", root)).not.toContain("your owner gave you");
  });
});

describe("the page", () => {
  const html = '<title>Oriel</title><link rel="icon" href="/icon.svg" /><link rel="manifest" href="/m" /><link rel="apple-touch-icon" href="/icon-192.png" />';
  it("is left alone until something is chosen", () => {
    expect(pageWithLook(html, { name: "Oriel", defaultName: "Oriel", picture: null, logo: null })).toBe(html);
  });
  it("carries the name and logo, and a name can't become markup", () => {
    const page = pageWithLook(html, { name: `</title><script>"$&'`, defaultName: "Oriel", picture: null, logo: "/look/logo?v=ab" });
    expect(page).not.toContain("<script");
    expect(page).toContain("<title>&#60;/title&#62;&#60;script&#62;&#34;$&#38;&#39;</title>");
    expect(page).toContain('rel="icon" href="/look/logo?v=ab"');
    expect(page).toContain('rel="apple-touch-icon" href="/look/logo?v=ab"');
    expect(page).toContain('rel="manifest" href="/m"');
  });
});

describe("in the terminal", () => {
  it("draws a PNG logo in its own colours, whatever way its rows are stored", () => {
    for (const filter of [0, 1]) {
      const art = logoArt(png(24, 24, [200, 40, 90, 255], filter))!;
      expect(art).toHaveLength(6);
      expect(art[0]).toContain("\x1b[38;2;200;40;90;48;2;200;40;90m▀");
    }
    expect(logoArt(png(24, 24, [200, 40, 90, 0]))!.join("").trim()).toBe("");
    // Wide logos keep their shape: nothing above or below.
    const wide = logoArt(png(48, 12))!;
    expect(wide[0]!.trim()).toBe("");
    expect(wide[3]).toContain("▀");
  });

  it("gives up on what it can't read, without failing", () => {
    const good = png(24, 24);
    for (const file of [SVG, good.subarray(0, 40), good.subarray(0, good.length - 30), claims(2000, 2000), claims(1e6, 1e6), Buffer.alloc(0)]) expect(logoArt(file)).toBeNull();
  });

  it("puts the logo in the bird's place, and writes a name the block letters lack as text", () => {
    const art = logoArt(png(24, 24))!;
    expect(splashLines(true, "Wren", art)[0]).toContain("200;40;90");
    expect(splashLines(false, "さくら").join("\n")).toContain("さくら");
    expect(splashLines(false, "A very long name indeed").join("\n")).toContain("A very long name indeed");
    expect(splashLines(false, "Zoë")).toEqual(splashLines(false, "Zoe"));
    expect(splashLines(false, "さくら", null)).toEqual(["さくら"]);
  });
});

describe("over the API", () => {
  function setup() {
    const config = normalizeConfig({ dataDir: tmp() });
    const auth = new Auth(config.dataDir);
    const registry = new Registry(config, async () => []);
    const look = new Look(tmp());
    const app = createApp(config, registry, new TaskStore(registry, async () => "", null), auth, undefined, undefined, undefined, undefined, null, undefined, undefined, undefined, { look });
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const ask = (method: string, path: string, body?: string | Uint8Array, token = owner, extra: Record<string, string> = {}) =>
      app.request(path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, ...(body === undefined ? {} : { body: body as BodyInit }) });
    return { app, ask, look, named: auth.createToken("phone").token };
  }

  it("saves a name and images, says so in /api/info and the manifest, and resets", async () => {
    const { ask } = setup();
    expect(await (await ask("PUT", "/api/look", JSON.stringify({ name: "Wren" }))).json()).toMatchObject({ name: "Wren", defaultName: "Oriel" });
    const { picture, logo } = (await (await ask("PUT", "/api/look/picture", png(4, 4))).json()) as { picture: string; logo: null };
    expect(logo).toBeNull();
    const withLogo = (await (await ask("PUT", "/api/look/logo", png(512, 512))).json()) as { logo: string };
    expect(await (await ask("GET", "/api/info")).json()).toMatchObject({ name: "Wren", picture, logo: withLogo.logo });
    expect(await (await ask("GET", "/manifest.webmanifest", undefined, "")).json()).toMatchObject({ name: "Wren", short_name: "Wren", icons: [{ src: withLogo.logo, sizes: "512x512", type: "image/png" }] });
    expect((await ask("DELETE", "/api/look/logo")).status).toBe(200);
    expect(((await (await ask("GET", "/manifest.webmanifest")).json()) as { icons: unknown[] }).icons).toHaveLength(3);
    expect(await (await ask("DELETE", "/api/look")).json()).toEqual({ name: "Oriel", defaultName: "Oriel", picture: null, logo: null });
    expect((await ask("GET", picture)).status).toBe(404);
  });

  it("serves the images so that nothing in them can run", async () => {
    const { ask } = setup();
    // An image with a page hidden behind it: it is served as the image it starts as.
    const both = Buffer.concat([png(4, 4), Buffer.from("<script>alert(1)</script>")]);
    const { logo } = (await (await ask("PUT", "/api/look/logo", both, undefined, { "content-type": "text/html" })).json()) as { logo: string };
    const res = await ask("GET", logo, undefined, "");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect((await ask("GET", "/look/logo", undefined, "")).headers.get("cache-control")).toBe("no-cache");
  });

  it("sends on to the icon it comes with while there is no logo", async () => {
    const { ask } = setup();
    const res = await ask("GET", "/look/logo", undefined, "");
    expect([res.status, res.headers.get("location")]).toEqual([302, "/icon-192.png"]);
  });

  it("refuses files that aren't images, are damaged or are too large, and keeps what was there", async () => {
    const { ask, look } = setup();
    await ask("PUT", "/api/look/logo", png(4, 4));
    const before = look.view();
    const bad: [Uint8Array, number, RegExp][] = [
      [SVG, 400, /PNG, JPEG, WebP or GIF/],
      [Buffer.from("<html><script>alert(1)</script>"), 400, /PNG, JPEG, WebP or GIF/],
      [Buffer.alloc(0), 400, /empty/],
      [png(4, 4).subarray(0, 12), 400, /damaged/],
      [claims(5000, 10), 413, /5000 x 10/],
      [Buffer.concat([png(4, 4), Buffer.alloc(MAX_LOOK_BYTES)]), 413, /over 2 MB/],
    ];
    for (const [file, status, says] of bad) {
      const res = await ask("PUT", "/api/look/logo", file);
      expect(res.status, String(says)).toBe(status);
      expect(((await res.json()) as { error: string }).error).toMatch(says);
    }
    for (const body of ["not json", "null", '{"name":7}', "{}", JSON.stringify({ name: "x".repeat(33) })]) expect((await ask("PUT", "/api/look", body)).status, body).toBe(400);
    expect((await ask("PUT", "/api/look/other", png(4, 4))).status).toBe(404);
    expect(look.view()).toEqual(before);
  });

  it("is the owner's to change, and the picture is only for those signed in", async () => {
    const { ask, look, named } = setup();
    look.setImage("picture", png(4, 4));
    for (const [method, path, body] of [["PUT", "/api/look", '{"name":"X"}'], ["PUT", "/api/look/logo", png(4, 4)], ["DELETE", "/api/look/picture"], ["DELETE", "/api/look"]] as const) {
      expect((await ask(method, path, body, "")).status).toBe(401);
      expect((await ask(method, path, body, named)).status).toBe(403);
      expect((await ask(method, path, body, undefined, { origin: "https://evil.example" })).status).toBe(403);
    }
    const { picture } = look.view();
    expect(picture).not.toBeNull();
    expect((await ask("GET", picture!, undefined, "")).status).toBe(401);
    expect((await ask("GET", picture!, undefined, named)).status).toBe(200);
  });
});
