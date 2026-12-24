import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { foldersNamedIn } from "./apk.mjs";

const REPOSITORY = fileURLToPath(new URL("../../..", import.meta.url)).replace(/[\\/]$/, "");
const MOBILE = join(REPOSITORY, "apps", "mobile");
const ANDROID = join(MOBILE, "src-tauri", "gen", "android");
const OUTPUTS = join(ANDROID, "app", "build", "outputs");

const RUST_TARGET = "aarch64-linux-android";
const PLATFORM = "android-36";
const BUILD_TOOLS = "36.0.0";

function firstFolder(...places) {
  return places.find((place) => place && existsSync(place));
}

function newestNdk(sdk) {
  const folder = join(sdk, "ndk");
  if (!existsSync(folder)) return undefined;
  const versions = readdirSync(folder).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return versions.length ? join(folder, versions.at(-1)) : undefined;
}

function hasRustTarget(env) {
  const asked = spawnSync("rustc", ["--print", "target-libdir", "--target", RUST_TARGET], { env, encoding: "utf8" });
  return asked.status === 0 && existsSync(asked.stdout.trim());
}

export function toolsIn(env, home = homedir()) {
  const sdk = firstFolder(env.ANDROID_HOME, join(home, "Android", "Sdk"), join(home, "Library", "Android", "sdk"));
  const ndk = env.NDK_HOME && existsSync(env.NDK_HOME) ? env.NDK_HOME : sdk && newestNdk(sdk);
  const missing = [
    ...(sdk ? [] : ["the Android SDK (set ANDROID_HOME)"]),
    ...(sdk && !existsSync(join(sdk, "platforms", PLATFORM)) ? [`the SDK package platforms;${PLATFORM}`] : []),
    ...(sdk && !existsSync(join(sdk, "build-tools", BUILD_TOOLS)) ? [`the SDK package build-tools;${BUILD_TOOLS}`] : []),
    ...(ndk ? [] : ["the Android NDK (the SDK package ndk;28.2.13676358, or set NDK_HOME)"]),
    ...(hasRustTarget(env) ? [] : [`Rust's ${RUST_TARGET} target (rustup target add ${RUST_TARGET})`]),
  ];
  return { sdk, ndk, missing };
}

const isRoot = (folder) => parse(folder).root === folder;

export function namedFolders(env, homes = [homedir(), userInfo().homedir]) {
  const everyHome = [...new Set(homes.filter(existsSync).flatMap((home) => [home, realpathSync(home)]))];
  const folders = [
    ...everyHome.map((home) => [home, "/home"]),
    [REPOSITORY, "/annex"],
    [env.RUSTUP_HOME ?? join(homedir(), ".rustup"), "/rustup"],
    [env.CARGO_HOME ?? join(homedir(), ".cargo"), "/cargo"],
  ];
  return folders.filter(([folder]) => !isRoot(folder)).map(([folder, name]) => [folder.replace(/[\\/]+$/, ""), name]);
}

export function rustSettings(folders) {
  const flags = folders.flatMap(([folder, name]) => ["--remap-path-prefix", `${folder}=${name}`]);
  return `[target.'cfg(target_os = "android")']\nrustflags = ${JSON.stringify(flags)}\n`;
}

const cFlags = (folders) => folders.map(([folder, name]) => `'-ffile-prefix-map=${folder}=${name}'`).join(" ");

function whatIsMissing({ missing }) {
  console.error(`The Android build needs:\n${missing.map((one) => `  - ${one}`).join("\n")}\nNothing was downloaded. docs/MOBILE.md has the sizes.`);
  return 1;
}

function build({ options, made }) {
  const tools = toolsIn(process.env);
  if (tools.missing.length) return whatIsMissing(tools);
  const ownFolder = mkdtempSync(join(tmpdir(), "annex-phone-build-"));
  try {
    const folders = namedFolders(process.env);
    const settings = join(ownFolder, "rust.toml");
    writeFileSync(settings, rustSettings(folders));
    const cli = join(REPOSITORY, "node_modules", "@tauri-apps", "cli", "tauri.js");
    const built = spawnSync(process.execPath, [cli, "android", "build", ...options, "--target", "aarch64", "--ci", "--", "--config", settings], {
      cwd: MOBILE,
      env: { ...process.env, ANDROID_HOME: tools.sdk, NDK_HOME: tools.ndk, ANDROID_USER_HOME: ownFolder, CC_SHELL_ESCAPED_FLAGS: "1", CFLAGS_aarch64_linux_android: cFlags(folders) },
      stdio: "inherit",
    });
    return built.status === 0 ? check(join(OUTPUTS, made), folders) : (built.status ?? 1);
  } finally {
    rmSync(ownFolder, { recursive: true, force: true });
  }
}

export function check(file, folders) {
  const found = foldersNamedIn(readFileSync(file), [...new Set(folders.map(([folder]) => folder))]);
  if (found.length === 0) {
    console.log(`${file}\nIt names no folder of this computer.`);
    return 0;
  }
  console.error(`${file} names folders of this computer, so do not share it:\n${found.map(({ name, folder, times }) => `  - ${name}: ${folder}, ${times} times`).join("\n")}`);
  return 1;
}

function test() {
  const tools = toolsIn(process.env);
  if (tools.missing.length) return whatIsMissing(tools);
  if (!existsSync(join(ANDROID, "tauri.settings.gradle"))) {
    console.error("Build the app once first (android:debug): that makes the Gradle settings these tests need.");
    return 1;
  }
  const isWindows = process.platform === "win32";
  const tested = spawnSync(isWindows ? "gradlew.bat" : "./gradlew", ["--console=plain", ":app:testUniversalDebugUnitTest"], {
    cwd: ANDROID,
    env: { ...process.env, ANDROID_HOME: tools.sdk, NDK_HOME: tools.ndk },
    stdio: "inherit",
    shell: isWindows,
  });
  return tested.status ?? 1;
}

const JOBS = {
  debug: () => build({ options: ["--debug", "--apk"], made: join("apk", "universal", "debug", "app-universal-debug.apk") }),
  release: () => build({ options: ["--apk"], made: join("apk", "universal", "release", "app-universal-release-unsigned.apk") }),
  bundle: () => build({ options: ["--aab"], made: join("bundle", "universalRelease", "app-universal-release.aab") }),
  test,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const job = JOBS[process.argv[2]];
  if (!job) console.error(`Name one of: ${Object.keys(JOBS).join(", ")}`);
  process.exitCode = job ? job() : 1;
}
