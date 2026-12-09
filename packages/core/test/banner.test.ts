import { describe, expect, it } from "vitest";
import { banner, type BannerInfo } from "../src/banner.js";

const info: BannerInfo = {
  name: "Tether",
  version: "0.0.1",
  url: "http://0.0.0.0:4400",
  providers: [
    { id: "mac", online: true, models: 1 },
    { id: "lab3", online: false, models: 0, error: "timeout" },
  ],
  slots: { router: "mac/llama3.2:3b" },
};

describe("banner", () => {
  it("prints plain lines when not a terminal", () => {
    const out = banner(info, { tty: false, env: {} });
    expect(out).not.toContain("\x1b[");
    expect(out).toContain("provider lab3: offline (timeout)");
    expect(out).toContain("Tether core on http://0.0.0.0:4400");
  });

  it("prints plain lines when NO_COLOR is set", () => {
    expect(banner(info, { tty: true, env: { NO_COLOR: "1" } })).not.toContain("\x1b[");
  });

  it("draws the orb, the name and live status in a terminal", () => {
    const out = banner(info, { tty: true, env: {} });
    const text = out.replace(/\x1b\[[0-9;]*m/g, "");
    expect(text).toContain("██"); // the block-letter name
    expect(out).toContain("38;2;58;103;224"); // a healthy line
    expect(out).toContain("38;2;200;32;62"); // an offline provider
    expect(text).toContain("tether  v0.0.1");
    expect(text).toContain("1 online · mac");
    expect(text).toContain("worker   not set");
    expect(text).toContain("lab3     offline (timeout)");
  });
});
