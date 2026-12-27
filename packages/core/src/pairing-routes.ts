import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { setCookie } from "hono/cookie";
import { DEVICE_COOKIE, DEVICE_SECONDS, TokenNameError, TokenSaveError, type Auth } from "./auth.js";
import type { Config } from "./config.js";
import { browserLink, freePhoneName, PairingCodes, pairingLink, phoneAddresses } from "./pairing.js";
import { qrRows } from "./qr.js";
import type { Env } from "./server.js";

const MAX_BODY_BYTES = 4 * 1024;
const AUTH_OFF = 'token auth is off (server.auth is "off"), so there is no phone to pair';
const OWNER_ONLY = "only the owner token can pair a phone";
const NOT_FROM_A_PHONE = "Phones are paired and removed on your computer.";
const BAD_CODE = "that code is wrong, was used, or has ended; make a new one";
const NO_ADDRESS = "This core has no address a phone can reach. Give it an https name (docs/REMOTE.md) and list it in server.allowedHosts, then try again.";

export interface PairingDeps {
  auth: Auth | undefined;
  server: Config["server"];
  tokenEnded: (name: string) => void;
  isHttps: (c: Context) => boolean;
  codes?: PairingCodes;
}

async function bodyOf(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null);
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

export function mountPairing(app: Hono<Env>, { auth, server, tokenEnded, isHttps, codes = new PairingCodes() }: PairingDeps): void {
  const limitBody = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "request body is too large" }, 413) });
  const withAuth = (handler: (c: Context<Env>, tokens: Auth) => Response | Promise<Response>) => async (c: Context<Env>) => {
    c.header("cache-control", "no-store");
    if (!auth) return c.json({ error: AUTH_OFF }, 409);
    try {
      return await handler(c, auth);
    } catch (e) {
      if (e instanceof TokenSaveError) return c.json({ error: e.message }, 500);
      if (e instanceof TokenNameError) return c.json({ error: e.message }, e.kind === "taken" ? 409 : 400);
      throw e;
    }
  };

  const refused = (c: Context<Env>): string | null => {
    const principal = c.get("principal");
    if (principal.kind !== "owner") return OWNER_ONLY;
    return principal.device === undefined ? null : NOT_FROM_A_PHONE;
  };

  app.get("/api/pairing", withAuth((c) => {
    const no = refused(c);
    if (no) return c.json({ error: no }, 403);
    return c.json({ addresses: phoneAddresses(server) });
  }));

  app.post("/api/pairing", limitBody, withAuth(async (c, tokens) => {
    const no = refused(c);
    if (no) return c.json({ error: no }, 403);
    const { name: givenName, address: givenAddress, browser = false } = await bodyOf(c);
    if (typeof browser !== "boolean") return c.json({ error: "browser must be true or false" }, 400);
    if (givenName !== undefined && typeof givenName !== "string") return c.json({ error: "name must be text" }, 400);
    const addresses = phoneAddresses(server);
    const address = givenAddress ?? addresses[0];
    if (address === undefined) return c.json({ error: NO_ADDRESS }, 409);
    if (typeof address !== "string" || !addresses.includes(address)) return c.json({ error: `address must be one of: ${addresses.join(", ")}` }, 400);
    const name = givenName?.trim() || freePhoneName([...tokens.listTokens(), ...tokens.listDevices()].map((t) => t.name));
    tokens.checkNewName(name);
    const { code, expires } = codes.make(name, browser);
    const link = browser ? browserLink(address, code) : pairingLink(address, code);
    return c.json({ name, address, code, expires, link, qr: qrRows(link) }, 201);
  }));

  app.post("/api/pair", limitBody, withAuth(async (c, tokens) => {
    const { code } = await bodyOf(c);
    const pairs = typeof code === "string" ? codes.redeem(code) : null;
    if (pairs === null) return c.json({ error: BAD_CODE }, 403);
    const { name } = pairs;
    if (pairs.browser) {
      // The page is never shown the secret: it is only in a cookie that scripts can't read.
      setCookie(c, DEVICE_COOKIE, tokens.createDevice(name).token, { httpOnly: true, sameSite: "Strict", path: "/", maxAge: DEVICE_SECONDS, secure: isHttps(c) });
      return c.json({ name }, 201);
    }
    const { token } = tokens.createToken(name);
    return c.json({ name, token }, 201);
  }));

  app.post("/api/unpair", withAuth((c, tokens) => {
    const principal = c.get("principal");
    if (principal.kind !== "named") return c.json({ error: "the owner token cannot be unpaired" }, 403);
    tokens.revokeToken(principal.name);
    tokenEnded(principal.name);
    return c.json({ revoked: principal.name });
  }));
}
