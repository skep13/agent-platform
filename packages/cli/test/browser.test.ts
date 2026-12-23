import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { Client } from "../src/client.js";
import { renderEvent } from "../src/render.js";

const at = "2026-12-23T10:00:00.000Z";
const command = (...argv: string[]) => parseInvocation(argv, {}).command;

describe("a job with a browser, from the terminal", () => {
  it("is asked for with --browser, and each site and host by name", () => {
    expect(command("code", "look it up", "--browser")).toMatchObject({ name: "code", browser: { sites: [], local: [] } });
    expect(command("code", "look it up", "--browser", "--site", "docs.example", "--site", "shop.example", "--local-site", "nas.lan:8080")).toMatchObject({ browser: { sites: ["docs.example", "shop.example"], local: ["nas.lan:8080"] } });
    expect(command("code", "look it up")).not.toHaveProperty("browser");
  });

  it("is refused with any other command, and with a session that goes on", () => {
    expect(() => command("start", "look it up", "--browser")).toThrow("--browser");
    expect(() => command("list", "--site", "a.example")).toThrow("--site");
    expect(() => command("code", "--browser")).toThrow("--browser");
    expect(() => command("code", "x", "--browser", "--site", " ")).toThrow("--site");
  });

  it("goes to the server with the job", async () => {
    const sent: unknown[] = [];
    const client = new Client("http://127.0.0.1:4400", async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: "t1" }), { status: 201, headers: { "content-type": "application/json" } });
    });
    await client.start("look it up", { skill: "code", browser: { sites: ["docs.example"], local: [] } });
    expect(sent).toMatchObject([{ browser: { sites: ["docs.example"], local: [] } }]);
  });

  it("shows each page on one line, whatever its title holds", () => {
    expect(renderEvent({ type: "browser", at, phase: "page", address: "https://a.example/", title: "Hi\n  you" })).toContain("Browser: Hi you at https://a.example/");
    expect(renderEvent({ type: "browser", at, phase: "closed", reason: "it opened more than 2 pages", pages: 3, bytes: 10 })).toContain("The browser was closed: it opened more than 2 pages");
  });
});
