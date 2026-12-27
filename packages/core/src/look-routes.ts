import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { isLookImage, LOGO_PATH, LookError, MAX_LOOK_BYTES, type Look, type LookImage } from "./look.js";
import { BYTES_PER_MB } from "./uploads.js";
import type { Env } from "./server.js";

const DEFAULT_ICON = "/icon-192.png";
const YEAR_SECONDS = 31_536_000;
const NAME_BODY_BYTES = 4 * 1024;
/** Should a browser ever open one of these as a page, nothing in it may run or load. */
const IMAGE_POLICY = "default-src 'none'; sandbox";

const tooLarge = (what: string) => (c: Context) => c.json({ error: `${what} is too large.` }, 413);

/** The agent's own name, picture and logo. Everyone who may sign in sees them; only the owner changes them. */
export function mountLook(app: Hono<Env>, look: Look): void {
  const changed = async (c: Context<Env>, change: () => void | Promise<void>) => {
    if (c.get("principal").kind !== "owner") return c.json({ error: "only the owner token can change the agent's name, picture and logo" }, 403);
    try {
      await change();
      return c.json(look.view());
    } catch (e) {
      if (!(e instanceof LookError)) throw e;
      return c.json({ error: e.message }, e.kind === "too_large" ? 413 : 400);
    }
  };
  const serve = (c: Context<Env>, which: LookImage) => {
    const image = look.image(which);
    if (!image) return null;
    const lasting = c.req.query("v") === image.id;
    return c.body(image.bytes, 200, {
      "content-type": image.type,
      "content-security-policy": IMAGE_POLICY,
      "x-content-type-options": "nosniff",
      "cache-control": lasting ? `private, max-age=${YEAR_SECONDS}, immutable` : "no-cache",
    });
  };

  app.get("/api/look", (c) => c.json(look.view()));
  app.put("/api/look", bodyLimit({ maxSize: NAME_BODY_BYTES, onError: tooLarge("That name") }), (c) =>
    changed(c, async () => look.setName(((await c.req.json().catch(() => null)) as { name?: unknown } | null)?.name)));
  app.delete("/api/look", (c) => changed(c, () => look.reset()));

  app.get("/api/look/picture", (c) => serve(c, "picture") ?? c.json({ error: "not found" }, 404));
  app.put("/api/look/:which", bodyLimit({ maxSize: MAX_LOOK_BYTES, onError: (c) => c.json({ error: `That image is over ${MAX_LOOK_BYTES / BYTES_PER_MB} MB.` }, 413) }), async (c) => {
    const which = c.req.param("which");
    if (!isLookImage(which)) return c.json({ error: "not found" }, 404);
    return changed(c, async () => look.setImage(which, new Uint8Array(await c.req.arrayBuffer())));
  });
  app.delete("/api/look/:which", (c) => {
    const which = c.req.param("which");
    return isLookImage(which) ? changed(c, () => look.reset(which)) : c.json({ error: "not found" }, 404);
  });

  app.get(LOGO_PATH, (c) => serve(c, "logo") ?? c.redirect(DEFAULT_ICON, 302));
}
