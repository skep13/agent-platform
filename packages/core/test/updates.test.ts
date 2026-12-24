import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isNewer, newestRelease, Updates, type UpdatesOptions } from "../src/updates.js";

const tags = (...names: string[]) => names.map((n) => `0123abcd\trefs/tags/${n}`).join("\n");

function updates(more: Partial<UpdatesOptions> = {}, installed = true) {
  const root = mkdtempSync(join(tmpdir(), "annex-updates-"));
  if (installed) writeFileSync(join(root, ".installed-by-install-sh"), "/bin\n");
  const restart = vi.fn(), install = vi.fn(async () => {});
  const u = new Updates({ file: join(root, "updates.json"), root, version: "0.1.0", service: true, busy: () => false, restart, install, listTags: async () => tags("v0.1.0", "v0.2.0"), ...more });
  return { u, restart, install: (more.install as typeof install) ?? install };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("reads versions as numbers, and never goes back", () => {
  expect(newestRelease(tags("v0.9.0", "v0.10.0", "oriel-v3.0.0", "v2.0.0-beta", "nightly"))).toBe("0.10.0");
  expect(newestRelease("")).toBeNull();
  expect([isNewer("0.10.0", "0.9.9"), isNewer("0.1.0", "0.1.0"), isNewer("0.1.0", "0.2.0"), isNewer("x", "0.1.0")]).toEqual([true, false, false, false]);
});

describe("updating by itself", () => {
  it("installs a newer release and restarts", async () => {
    const { u, install, restart } = updates();
    await u.tick();
    expect(install).toHaveBeenCalledWith("0.2.0");
    vi.advanceTimersByTime(500);
    expect(restart).toHaveBeenCalledOnce();
    u.stop();
  });

  it("does nothing when it is current, switched off, or was installed another way", async () => {
    const current = updates({ listTags: async () => tags("v0.1.0", "v0.0.9") });
    const off = updates();
    off.u.setAuto(false);
    const other = updates({}, false);
    for (const { u, install } of [current, off, other]) {
      await u.tick();
      expect(install).not.toHaveBeenCalled();
      u.stop();
    }
    expect(other.u.view().manual).toContain("the way you installed it");
  });

  it("waits again when a job begins in the last moment before the restart", async () => {
    let busy = false;
    const { u, restart } = updates({ busy: () => busy });
    await u.tick();
    expect(u.view().state).toBe("restart");
    busy = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(restart).not.toHaveBeenCalled();
    busy = false;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(restart).toHaveBeenCalledOnce();
    u.stop();
  });

  it("waits for work to finish, before installing and before restarting", async () => {
    let busy = true;
    const { u, install, restart } = updates({ busy: () => busy });
    await u.tick();
    expect(install).not.toHaveBeenCalled();
    busy = false;
    install.mockImplementationOnce(async () => void (busy = true));
    await u.tick();
    vi.advanceTimersByTime(1_000);
    expect(restart).not.toHaveBeenCalled();
    expect(u.view().state).toBe("restart");
    busy = false;
    await u.tick();
    vi.advanceTimersByTime(500);
    expect(restart).toHaveBeenCalledOnce();
    u.stop();
  });

  it("keeps running when a release does not install, says so, and does not keep trying it", async () => {
    const install = vi.fn(async () => Promise.reject(new Error("it did not start")));
    const { u, restart } = updates({ install });
    await u.tick();
    await u.tick();
    expect(install).toHaveBeenCalledOnce();
    expect(u.view().state).toBe("idle");
    vi.advanceTimersByTime(1_000);
    expect(restart).not.toHaveBeenCalled();
    u.stop();
  });

  it("leaves the restart to you when nothing would start it again", async () => {
    const { u, restart } = updates({ service: false });
    await u.tick();
    vi.advanceTimersByTime(1_000);
    expect(restart).not.toHaveBeenCalled();
    expect(u.view().state).toBe("restart");
    u.stop();
  });

  it("says when it cannot reach GitHub", async () => {
    const { u } = updates({ listTags: async () => Promise.reject(new Error("no network")) });
    expect((await u.check()).problem).toBe("Couldn't look for updates: no network");
  });
});
