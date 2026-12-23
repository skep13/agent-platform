import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

export interface BuildCache {
  folder: string;
  setting?: string;
}

export const BUILD_CACHES: readonly BuildCache[] = [
  { folder: ".cache", setting: "XDG_CACHE_HOME" },
  { folder: ".npm", setting: "npm_config_cache" },
  { folder: ".cargo", setting: "CARGO_HOME" },
  { folder: ".gradle", setting: "GRADLE_USER_HOME" },
  { folder: "go/pkg/mod", setting: "GOMODCACHE" },
  { folder: ".m2/repository" },
  { folder: ".local/share/pnpm/store", setting: "npm_config_store_dir" },
];

const BUILD_TOOLS = new Set([
  ".asdf", ".bun", ".bundle", ".cabal", ".cache", ".cargo", ".conda", ".deno", ".dotnet", ".elan", ".fnm", ".gem", ".ghcup", ".goenv", ".gradle", ".jenv", ".juliaup", ".local", ".m2", ".node-gyp",
  ".npm", ".nuget", ".nvm", ".opam", ".pnpm-store", ".pyenv", ".rbenv", ".rustup", ".rvm", ".sdkman", ".stack", ".virtualenvs", ".volta", ".yarn", ".tool-versions", ".nix-profile", ".nix-defexpr",
]);
const OF_LOCAL = new Set(["bin", "lib", "lib64", "include", "opt", "share", "pipx"]);
const OF_LOCAL_SHARE = new Set(["fnm", "man", "mise", "pipx", "pnpm", "rtx", "uv", "virtualenv", "virtualenvs"]);
const OF_LIBRARY = new Set(["Android", "Caches", "Developer", "Java", "Python", "pnpm"]);
const FOLDERS_OF_APPS = ["snap", "AppData"];
const SIGN_INS_AMONG_BUILD_TOOLS = [
  ".bundle/config",
  ".cache/chromium",
  ".cache/google-chrome",
  ".cache/huggingface/stored_tokens",
  ".cache/huggingface/token",
  ".cache/mozilla",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".conda/aau_token",
  ".gem/credentials",
  ".gradle/gradle.properties",
  ".m2/settings-security.xml",
  ".m2/settings.xml",
  ".nuget/NuGet",
  "Library/Caches/Chromium",
  "Library/Caches/Firefox",
  "Library/Caches/Google",
];

const namesIn = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder) : []);

const allBut = (home: string, folder: string, kept: ReadonlySet<string>): string[] =>
  namesIn(join(home, folder))
    .filter((name) => !kept.has(name))
    .map((name) => join(home, folder, name));

export function homeBeyondBuilds(home: string): string[] {
  const settings = namesIn(home).filter((name) => name.startsWith(".") && !BUILD_TOOLS.has(name));
  return [
    ...[...settings, ...FOLDERS_OF_APPS, ...SIGN_INS_AMONG_BUILD_TOOLS].map((name) => join(home, name)),
    ...allBut(home, ".local", OF_LOCAL),
    ...allBut(home, join(".local", "share"), OF_LOCAL_SHARE),
    ...(process.platform === "darwin" ? allBut(home, "Library", OF_LIBRARY) : []),
  ].filter(existsSync);
}

export const cachesIn = (home: string): { setting?: string; at?: string }[] =>
  BUILD_CACHES.map(({ folder, setting }) => {
    const path = join(home, folder);
    return { ...(setting === undefined ? {} : { setting }), ...(existsSync(path) ? { at: realpathSync(path) } : {}) };
  });
