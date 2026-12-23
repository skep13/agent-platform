import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Scheduler } from "../src/schedules.js";
import { isPrivateAddress, jobWebAllows, parseJobWeb } from "../src/web-policy.js";

const dns = (map: Record<string, string[]>) => async (host: string) => {
  if (!map[host]) throw new Error("ENOTFOUND");
  return map[host]!;
};
const publicDns = dns({ "bbc.co.uk": ["151.101.0.81"], "news.bbc.co.uk": ["151.101.0.81"], "api.github.com": ["140.82.121.6"], "evil.example": ["192.168.1.10"], "mixed.example": ["8.8.8.8", "10.0.0.1"], "example.org": ["93.184.215.14"] });

describe("web access for jobs", () => {
  it("checks what the owner gave", () => {
    expect(parseJobWeb(undefined)).toBeUndefined();
    expect(parseJobWeb({ search: false, sites: [] })).toBeUndefined();
    expect(parseJobWeb({ search: true })).toEqual({ search: true, sites: [] });
    expect(parseJobWeb({ sites: ["https://BBC.co.uk/news", "*.github.com", "*"] })).toEqual({ search: false, sites: ["bbc.co.uk", "*.github.com", "*"] });
    for (const bad of ["localhost", "nas.local", "lab1.tail35b6c6.ts.net", "192.168.1.10", "intranet", "x"]) expect(() => parseJobWeb({ sites: [bad] })).toThrow();
  });

  it("allows only what was set up", async () => {
    const web = { search: true, sites: ["bbc.co.uk", "*.github.com"] };
    expect(await jobWebAllows(web, "search weather", publicDns)).toBe(true);
    expect(await jobWebAllows({ search: false, sites: ["bbc.co.uk"] }, "search weather", publicDns)).toBe(false);
    expect(await jobWebAllows(web, "fetch https://bbc.co.uk/news", publicDns)).toBe(true);
    expect(await jobWebAllows(web, "fetch https://news.bbc.co.uk/x", publicDns)).toBe(true);
    expect(await jobWebAllows(web, "fetch https://api.github.com/repos", publicDns)).toBe(true);
    expect(await jobWebAllows(web, "fetch https://example.org/", publicDns)).toBe(false);
    expect(await jobWebAllows(web, "fetch https://notbbc.co.uk/", publicDns)).toBe(false);
    expect(await jobWebAllows(web, "run rm -rf /", publicDns)).toBe(false);
    expect(await jobWebAllows(undefined, "search x", publicDns)).toBe(false);
  });

  it("never reaches home, lab or Tailscale addresses, even with *", async () => {
    const any = { search: false, sites: ["*"] };
    expect(await jobWebAllows(any, "fetch https://example.org/", publicDns)).toBe(true);
    for (const url of ["http://192.168.1.10:8006/", "http://127.0.0.1:4400/api", "http://[::1]/", "http://100.99.101.124/", "http://localhost/", "http://lab1.tail35b6c6.ts.net/", "http://nas.local/", "https://evil.example/", "https://mixed.example/", "https://nowhere.example/", "https://user:pw@example.org/", "file:///etc/passwd"]) {
      expect(await jobWebAllows(any, `fetch ${url}`, publicDns), url).toBe(false);
    }
  });

  it("asks DNS once, and hands the addresses it checked to the fetch that follows", async () => {
    const answers = [["93.184.215.14"], ["192.168.1.10"]];
    let asked = 0;
    const rebinding = async () => answers[Math.min(asked++, answers.length - 1)]!;
    const pinned: string[][] = [];
    expect(await jobWebAllows({ search: false, sites: ["example.org"] }, "fetch https://example.org/", rebinding, (a) => pinned.push(a))).toBe(true);
    expect(asked).toBe(1);
    expect(pinned).toEqual([["93.184.215.14"]]);
    expect(await jobWebAllows({ search: false, sites: ["example.org"] }, "fetch https://example.org/", rebinding, (a) => pinned.push(a))).toBe(false);
    expect(pinned).toHaveLength(1);
  });

  it("knows which addresses are private", () => {
    for (const ip of ["10.1.2.3", "172.16.0.1", "192.168.3.7", "127.0.0.1", "169.254.1.1", "100.64.0.1", "100.127.255.255", "0.0.0.0", "::1", "fd7a:115c:a1e0::1", "fe80::1", "::ffff:192.168.1.1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "100.128.0.1", "172.32.0.1", "151.101.0.81", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("knows the reserved ranges, and an IPv4 address written inside an IPv6 one", () => {
    for (const ip of ["192.0.2.1", "192.88.99.1", "198.18.0.1", "198.51.100.7", "203.0.113.9", "224.0.0.1", "255.255.255.255", "::ffff:7f00:1", "::7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:0:1::1", "2001:db8::1", "3fff::1", "fe80::1%eth0", "[::1]", "x"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["192.0.1.1", "192.88.98.1", "223.255.255.255", "2a01:4f8::1", "[2606:4700::1111]"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("is saved with the job, and bad sites are refused", () => {
    const s = new Scheduler(mkdtempSync(join(tmpdir(), "annex-webjob-")), async () => ({ chat: "c" }));
    expect(s.add({ name: "news", prompt: "p", every: "daily", time: "08:00", web: { search: true, sites: ["bbc.co.uk"] } }).web).toEqual({ search: true, sites: ["bbc.co.uk"] });
    expect(() => s.add({ name: "bad", prompt: "p", every: "daily", time: "08:00", web: { sites: ["192.168.1.10"] } })).toThrow(/public site/);
  });
});
