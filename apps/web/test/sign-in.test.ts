import { afterEach, expect, it, vi } from "vitest";
import { api, Unauthorized } from "../src/api";
import { call } from "../src/chat-lib";

afterEach(() => vi.unstubAllGlobals());

it("says nobody is signed in the same way for every call the front page makes, so it can show its sign-in box", async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "missing token" }), { status: 401 }));
  await expect(api.models()).rejects.toBeInstanceOf(Unauthorized);
  await expect(api.info()).rejects.toBeInstanceOf(Unauthorized);
  await expect(call("/api/chats")).rejects.toBeInstanceOf(Unauthorized);
});
