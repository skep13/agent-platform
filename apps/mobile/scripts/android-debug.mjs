import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

function build() {
  const { sdk, ndk, missing } = toolsIn(process.env);
  if (missing.length) {
    console.error(`The Android build needs:\n${missing.map((one) => `  - ${one}`).join("\n")}\nNothing was downloaded. docs/MOBILE.md has the sizes.`);
    return 1;
  }
  const throwawayKeys = mkdtempSync(join(tmpdir(), "annex-phone-key-"));
  try {
    const cli = fileURLToPath(new URL("../../../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
    const built = spawnSync(process.execPath, [cli, "android", "build", "--debug", "--apk", "--target", "aarch64", "--ci"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, ANDROID_HOME: sdk, NDK_HOME: ndk, ANDROID_USER_HOME: throwawayKeys },
      stdio: "inherit",
    });
    return built.status ?? 1;
  } finally {
    rmSync(throwawayKeys, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = build();
