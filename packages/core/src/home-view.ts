import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const CACHES_OF_BUILDS = [
  "bazel", "bazelisk", "bun", "cabal", "ccache", "composer/files", "composer/repo", "coursier", "Cypress", "deno", "electron", "electron-builder", "esbuild", "fontconfig", "ghcide", "ghcup", "go-build", "golangci-lint", "gopls",
  "hie-bios", "huggingface/datasets", "huggingface/hub", "ms-playwright", "mypy", "nix", "node", "node-gyp", "pdm", "pip", "pipenv", "pnpm", "pre-commit", "puppeteer", "pypoetry/artifacts", "pypoetry/virtualenvs", "ruff", "sccache",
  "stack", "torch", "turbo", "typescript", "uv", "virtualenv", "yarn", "zig",
];
const CACHES_ON_MACOS = ["CocoaPods", "Homebrew", "Yarn", "org.swift.swiftpm"];

interface ToolFolder {
  folder: string;
  read?: readonly string[];
  copy?: readonly string[];
  setting?: string;
  alsoAt?: string;
}

const WHOLE = [""];
const TOOL_FOLDERS: readonly ToolFolder[] = [
  { folder: ".cache", copy: CACHES_OF_BUILDS, setting: "XDG_CACHE_HOME" },
  { folder: ".npm", copy: ["_cacache", "_npx", "_prebuilds"], setting: "npm_config_cache" },
  { folder: ".cargo", read: ["bin", "env"], copy: ["git", "registry"], setting: "CARGO_HOME" },
  { folder: ".gradle", copy: ["caches", "jdks", "native", "wrapper"], setting: "GRADLE_USER_HOME" },
  { folder: ".m2", read: ["toolchains.xml"], copy: ["repository", "wrapper"] },
  { folder: ".stack", read: ["programs"], copy: ["indices", "pantry", "setup-exe-cache", "setup-exe-src", "snapshots"], setting: "STACK_ROOT" },
  { folder: ".cabal", read: ["bin", "lib", "share"], copy: ["packages", "store"], setting: "CABAL_DIR", alsoAt: ".config/cabal" },
  { folder: ".config/cabal" },
  { folder: ".local/state/cabal", copy: ["store"] },
  { folder: ".nuget", copy: ["packages"] },
  { folder: ".bundle", copy: ["cache", "plugin"] },
  { folder: ".gem", read: ["ruby", "specs"] },
  { folder: ".conda", read: ["environments.txt", "envs", "pkgs"] },
  { folder: "go/pkg/mod", copy: WHOLE, setting: "GOMODCACHE" },
  { folder: "go/pkg/sumdb", copy: WHOLE },
  { folder: ".local/share/pnpm/store", copy: WHOLE, setting: "npm_config_store_dir" },
];

const ONLY_TO_READ = [
  ".asdf", ".bun", ".deno", ".dotnet", ".elan", ".fnm", ".ghcup", ".goenv", ".jenv", ".juliaup", ".node-gyp", ".nvm", ".opam", ".pnpm-store", ".pyenv", ".rbenv", ".rustup", ".rvm", ".sdkman", ".virtualenvs", ".volta", ".yarn",
  ".tool-versions", ".nix-profile", ".nix-defexpr", ".config/nvm",
  ...["bin", "include", "lib", "lib64", "opt", "pipx", "state/nix"].map((name) => `.local/${name}`),
  ...["fnm", "man", "mise", "nvm", "pipx", "pnpm", "rtx", "rustup", "uv/python", "uv/tools", "virtualenv", "virtualenvs"].map((name) => `.local/share/${name}`),
];
const OF_LIBRARY = ["Android", "Developer", "Java", "Python", "pnpm", ...[...CACHES_OF_BUILDS, ...CACHES_ON_MACOS].map((name) => `Caches/${name}`)].map((name) => `Library/${name}`);
const FOLDERS_OF_APPS = new Set(["AppData", "snap"]);

const SIGN_IN_SETTINGS = [
  "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE", "AZURE_CONFIG_DIR", "BUNDLE_USER_CONFIG", "CABAL_CONFIG", "CLAUDE_CONFIG_DIR", "CLOUDSDK_CONFIG", "CODEX_HOME", "DOCKER_CONFIG", "GH_CONFIG_DIR", "GIT_CONFIG_GLOBAL", "GNUPGHOME",
  "GOOGLE_APPLICATION_CREDENTIALS", "HF_TOKEN_PATH", "KUBECONFIG", "NETRC", "NPM_CONFIG_USERCONFIG", "PASSWORD_STORE_DIR", "PIP_CONFIG_FILE", "UV_CONFIG_FILE", "UV_CREDENTIALS_DIR", "npm_config_userconfig",
];
const SETTINGS_FOLDERS_OF_TOOLS = ["NuGet", "cabal", "configstore", "gcloud", "gh", "git", "go", "hub", "pip", "pnpm", "pypoetry", "rclone", "stack", "uv", "yarn"];
const MOVED_FOLDERS: readonly [setting: string, folder: string][] = [
  ["XDG_CACHE_HOME", ".cache"], ["XDG_DATA_HOME", ".local/share"], ["XDG_STATE_HOME", ".local/state"], ["CARGO_HOME", ".cargo"], ["STACK_ROOT", ".stack"], ["CABAL_DIR", ".cabal"], ["GRADLE_USER_HOME", ".gradle"], ["BUNDLE_USER_HOME", ".bundle"],
];

const partsOf = ({ folder, read = [], copy = [] }: ToolFolder): string[] => [...read, ...copy].map((part) => join(folder, part));
const LISTED = [...ONLY_TO_READ, ...TOOL_FOLDERS.flatMap(partsOf)];

const namesIn = (folder: string): string[] => (existsSync(folder) && lstatSync(realpathSync(folder)).isDirectory() ? readdirSync(folder) : []);
const isWithin = (folder: string, path: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
const isThere = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

export const isOwnersFile = (name: string): boolean => !name.startsWith(".") && !FOLDERS_OF_APPS.has(name) && !(process.platform === "darwin" && name === "Library");

export function shownInHome(home: string): string[] {
  const listed = [...LISTED, ...(process.platform === "darwin" ? OF_LIBRARY : [])].map((name) => join(home, name));
  const all = [...new Set([...namesIn(home).filter(isOwnersFile).map((name) => join(home, name)), ...listed])].filter(isThere);
  return all.filter((path) => !all.some((top) => top !== path && isWithin(top, path)));
}

function allBut(folder: string, shown: readonly string[]): string[] {
  return namesIn(folder).map((name) => join(folder, name)).flatMap((path) => {
    if (shown.includes(path)) return [];
    return shown.some((each) => isWithin(path, each)) ? allBut(path, shown) : [path];
  });
}

const pathIn = (setting: string): string[] => (process.env[setting] ?? "").split(setting === "KUBECONFIG" ? /[:;]/ : /\0/).map((path) => path.trim()).filter(isAbsolute).map((path) => resolve(path));

function movedSignIns(home: string): string[] {
  const holdsHome = (path: string): boolean => isWithin(path, home);
  const named = SIGN_IN_SETTINGS.flatMap(pathIn).filter((path) => !holdsHome(path));
  const settings = pathIn("XDG_CONFIG_HOME").flatMap((path) => (holdsHome(path) ? SETTINGS_FOLDERS_OF_TOOLS.map((name) => join(path, name)) : [path]));
  const parts = MOVED_FOLDERS.flatMap(([setting, folder]) => pathIn(setting).filter((path) => !holdsHome(path) && path !== join(home, folder)).flatMap((path) => allBut(path, LISTED.filter((name) => isWithin(folder, name)).map((name) => join(path, relative(folder, name))))));
  return [...named, ...settings, ...parts].filter(existsSync);
}

export const homeBeyondBuilds = (home: string): string[] => [...allBut(home, shownInHome(home)), ...movedSignIns(home)].filter(isThere);

export interface CacheCopy {
  from: string;
  at: string;
}

export interface ToolCaches {
  ownFolders: string[];
  copies: CacheCopy[];
  settings: { name: string; isInPlace: boolean }[];
}

export function toolCaches(home: string): ToolCaches {
  const there = TOOL_FOLDERS.filter(({ folder }) => existsSync(join(home, folder)));
  const parts = there.flatMap(({ folder, copy = [] }) => copy.map((part) => join(home, folder, part))).filter((path) => existsSync(path) && lstatSync(realpathSync(path)).isDirectory());
  return {
    ownFolders: there.filter(({ copy }) => copy !== WHOLE).map(({ folder }) => join(home, folder)),
    copies: parts.map((at) => ({ from: realpathSync(at), at })),
    settings: TOOL_FOLDERS.flatMap(({ folder, setting, alsoAt }) => (setting === undefined ? [] : [{ name: setting, isInPlace: [folder, ...(alsoAt === undefined ? [] : [alsoAt])].some((name) => existsSync(join(home, name))) }])),
  };
}
