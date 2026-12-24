import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jail } from "../src/jail.js";

const bubblewrap = vi.hoisted(() => "/usr/bin/bwrap");
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, existsSync: (path: string) => path === bubblewrap || fs.existsSync(path) };
});
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawnSync: (file: string, ...rest: never[]) => (file === bubblewrap ? { status: 0 } : real.spawnSync(file, ...rest)) };
});

const ownPlatform = process.platform;
const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, "platform", { value, configurable: true });
const made: string[] = [];
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "annex-jail-logins-")));
  made.push(dir);
  return dir;
};
const folder = (...parts: string[]) => {
  const dir = join(...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
};

afterEach(() => {
  setPlatform(ownPlatform);
  vi.unstubAllEnvs();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const manual = readFileSync(new URL("../../../docs/SUBSCRIPTIONS.md", import.meta.url), "utf8").replace(/\s+/g, " ");
const protectedList = /The protected paths include the CLIs' saved logins and settings \(([^)]*)\)/.exec(manual)?.[1] ?? "";
const inHome = [...protectedList.matchAll(/`~\/([^`]+?)\/?`/g)].map((m) => m[1]!);
const movedBy = [...protectedList.matchAll(/`\$([A-Z_]+)`/g)].map((m) => m[1]!);

const CLOUD_SIGN_INS = ["AWS_SHARED_CREDENTIALS_FILE", "AWS_CONFIG_FILE", "AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE", "AWS_LOGIN_CACHE_DIRECTORY", "GOOGLE_APPLICATION_CREDENTIALS", "CLOUDSDK_CONFIG", "AZURE_CONFIG_DIR", "AZURE_CLIENT_CERTIFICATE_PATH", "AZURE_FEDERATED_TOKEN_FILE"];

const READ_HIDDEN_BY: Partial<Record<NodeJS.Platform, (args: string[]) => string[]>> = {
  darwin: (args) => {
    const denied = args[1]!.split("\n").find((rule) => rule.startsWith("(deny file-read* "))!;
    return [...denied.matchAll(/\(subpath "([^"]*)"\)/g)].map((m) => m[1]!);
  },
  linux: (args) => args.filter((_, i) => args[i - 1] === "--tmpfs" || (args[i - 2] === "--ro-bind" && args[i - 1] === "/dev/null")),
};

function hiddenOn(platform: NodeJS.Platform, home: string): string[] {
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", ...CLOUD_SIGN_INS]) vi.stubEnv(name, process.env[name]?.startsWith(home) ? process.env[name] : "");
  vi.stubEnv("HOME", home);
  setPlatform(platform);
  const jailed = jail("/bin/true", [], temp());
  jailed.done();
  return READ_HIDDEN_BY[platform]!(jailed.args);
}

describe.skipIf(ownPlatform === "win32").each(["darwin", "linux"] as const)("the CLIs' logins in the %s jail", (platform) => {
  it("hides every path docs/SUBSCRIPTIONS.md lists as protected", () => {
    expect(inHome).toEqual(expect.arrayContaining([".claude", ".codex", ".local/share/opencode", ".config/arty-cli"]));
    expect(movedBy).toEqual(expect.arrayContaining(["CODEX_HOME", "CLAUDE_CONFIG_DIR"]));
    const home = temp();
    const listed = inHome.map((path) => folder(home, path));
    const moved = movedBy.map((name) => {
      const dir = folder(home, "moved", name);
      vi.stubEnv(name, dir);
      return dir;
    });
    expect(hiddenOn(platform, home)).toEqual(expect.arrayContaining([...listed, ...moved]));
  });

  it("hides the opencode and ArtyCode logins where the XDG variables put them, and any left in the home folder", () => {
    const home = temp();
    vi.stubEnv("XDG_DATA_HOME", join(home, "data"));
    vi.stubEnv("XDG_CONFIG_HOME", join(home, "settings"));
    const logins = ["data/opencode", "settings/arty-cli", ".local/share/opencode", ".config/arty-cli"].map((path) => folder(home, path));
    expect(hiddenOn(platform, home)).toEqual(expect.arrayContaining(logins));
  });

  it("hides the cloud sign-ins in the home folder, and where the environment moves them", () => {
    const home = temp();
    const usual = [".aws", ".azure", ".azd", ".IdentityService", ".config/gcloud"].map((path) => folder(home, path));
    const moved = CLOUD_SIGN_INS.map((name) => {
      const path = join(folder(home, "moved"), name);
      writeFileSync(path, "{}");
      vi.stubEnv(name, path);
      return path;
    });
    expect(hiddenOn(platform, home)).toEqual(expect.arrayContaining([...usual, ...moved]));
  });
});
