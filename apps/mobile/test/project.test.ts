import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { qrRows } from "../../../packages/core/src/qr.js";
import { toolsIn } from "../scripts/android.mjs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const json = (path: string) => JSON.parse(read(path)) as Record<string, any>;
const manifest = read("src-tauri/gen/android/app/src/main/AndroidManifest.xml");
const plist = read("src-tauri/Info.ios.plist");
const shell = read("src-tauri/src/lib.rs");
const capabilities = readdirSync(new URL("../src-tauri/capabilities", import.meta.url)).map((file) => json(`src-tauri/capabilities/${file}`));

describe("what a page inside the phone app may call", () => {
  const forTheCore = [...shell.match(/PHONE_PAGE_PERMISSIONS[^=]*= \[([^\]]*)\]/)![1]!.matchAll(/"([^"]+)"/g)].map((found) => found[1]);

  it("is six functions for the paired core's page, and none of them pairs, reads or scans", () => {
    expect(forTheCore).toEqual(["allow-sign-out", "allow-sign-in-again", "allow-open-share-link", "allow-notifications-on", "allow-set-notifications", "allow-notify-task"]);
    expect(shell).toContain(".local(false).remote(pattern.clone())");
  });

  it("gives no address any function before a phone is paired", () => {
    expect(capabilities).toHaveLength(2);
    for (const capability of capabilities) {
      expect(capability.remote).toBeUndefined();
      expect(capability.windows).toEqual(["main"]);
    }
  });

  it("keeps the camera and pairing for the app's own page", () => {
    const own = capabilities.flatMap((capability) => capability.permissions as string[]);
    expect(own.filter((permission) => !permission.startsWith("barcode-scanner:")).sort()).toEqual(["allow-dismiss-warning", "allow-open-phone", "allow-open-share-link", "allow-pair-phone", "allow-read-invitation", "allow-sign-out"]);
    expect(own.filter((permission) => /default$|\*/.test(permission))).toEqual([]);
  });

  it("runs only its own scripts on that page", () => {
    const { csp } = json("src-tauri/tauri.conf.json").app.security;
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/unsafe|\*/);
    expect(read("frontend/index.html")).not.toMatch(/<script>|<style>|\son\w+=|style=/);
    expect(read("frontend/start.js")).not.toMatch(/innerHTML|insertAdjacentHTML|eval\(/);
  });
});

describe("the camera, frames and signing out", () => {
  const android = read("src-tauri/src/device/android.rs");

  it("gives no page a camera or a microphone, and only the top page the key", () => {
    expect(shell).toContain(".on_permission_request(refuse_every_device)");
    expect(shell).toContain(".initialization_script(script_that_waits_for_a_key(PAGE_KEY_NAME))");
    expect(shell).toContain(".on_page_load(|window, page| page_loaded(&window, page.event(), page.url()))");
  });

  const stepsOf = (source: string) => [...source.matchAll(/WipeStep::new\("([^"]+)", \|\| (.+)\),\n/g)].map((found) => [found[1], found[2]]);

  it("wipes the web data, the cache and the notifications on Android, and hears of each failure", () => {
    expect(stepsOf(android)).toEqual([
      ["the cookies and storage of your core's pages", 'call::<Nothing>(&app.state::<Device>().0, "wipeWebData", ()).map(|_| ())'],
      ["the cache of the web view", 'call::<Nothing>(&app.state::<Device>().0, "wipeCache", ()).map(|_| ())'],
      ["the notifications on show", "app.notification().remove_active(Vec::new()).map_err(|error| error.to_string())"],
    ]);
    expect(android).toContain('call::<Nothing>(&app.state::<Device>().0, "forgetWayBack", ())');
  });

  it("wipes the web data and the notifications on an iPhone", () => {
    expect(stepsOf(read("src-tauri/src/device/ios.rs"))).toEqual([
      ["the cookies, storage and cache of your core's pages", "window.clear_all_browsing_data().map_err(|error| error.to_string())"],
      ["the notifications on show", "app.notification().remove_all_active().map_err(|error| error.to_string())"],
    ]);
  });
});

describe("the crates", () => {
  it("raises the parts whose older releases break the wipe and the notifications", () => {
    const lock = read("src-tauri/Cargo.lock");
    const version = (name: string) => lock.match(new RegExp(`name = "${name}"\nversion = "(\\d+)\\.(\\d+)\\.(\\d+)"`))!.slice(1).map(Number);
    const isAtLeast = (name: string, [major, minor, patch]: [number, number, number]) => {
      const [x, y, z] = version(name) as [number, number, number];
      return x > major || (x === major && (y > minor || (y === minor && z >= patch)));
    };
    expect(isAtLeast("wry", [0, 57, 2])).toBe(true);
    expect(isAtLeast("tauri-plugin-notification", [2, 8, 1])).toBe(true);
  });
});

describe("the Android project", () => {
  it("asks for the network, the camera and notifications, and drops what plugins add", () => {
    const asked = [...manifest.matchAll(/<uses-permission android:name="android\.permission\.(\w+)"( tools:node="remove")?/g)];
    expect(asked.filter((found) => !found[2]).map((found) => found[1])).toEqual(["INTERNET", "CAMERA", "POST_NOTIFICATIONS"]);
    expect(asked.filter((found) => found[2]).map((found) => found[1])).toEqual(["RECEIVE_BOOT_COMPLETED", "WAKE_LOCK", "VIBRATE"]);
  });

  it("installs on a device without a camera, whatever a library says", () => {
    expect(manifest).toContain('<uses-feature android:name="android.hardware.camera.any" android:required="false" />');
    expect(manifest).toContain('<uses-feature android:name="android.hardware.camera" android:required="false" />');
  });

  it("scans without a Google service, and keeps the older scanner for the iPhone only", () => {
    const gradle = read("src-tauri/gen/android/app/build.gradle.kts");
    expect(gradle).toContain('implementation("com.google.zxing:core:');
    expect(gradle).not.toMatch(/com\.google\.(android\.gms|mlkit|firebase|android\.datatransport)/);
    const parts = read("src-tauri/Cargo.toml").split(/^\[/m).filter((part) => part.includes("tauri-plugin-barcode-scanner"));
    expect(parts.map((part) => part.split("\n")[0])).toEqual([`target.'cfg(target_os = "ios")'.dependencies]`]);
  });

  it("tests its scanner with the very codes that the pairing page draws", () => {
    const codes = read("src-tauri/gen/android/app/src/test/resources/pairing-codes.txt").trim().split("\n\n").map((block) => block.split("\n"));
    expect(codes).toHaveLength(3);
    for (const [link, ...rows] of codes) expect(rows).toEqual(qrRows(link!));
  });

  it("keeps everything out of backups and lets no other app start a pairing", () => {
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/nothing_leaves_the_phone"');
    expect(manifest.match(/<intent-filter/g)).toHaveLength(1);
    expect(manifest).not.toMatch(/android:scheme|BROWSABLE|<provider/);
  });

  it("holds the token under a key that stays in the Android Keystore", () => {
    const plugin = read("src-tauri/gen/android/app/src/main/java/com/skep13/annex/phone/DevicePlugin.kt");
    expect(plugin).toContain('"AndroidKeyStore"');
    expect(plugin).toContain("noBackupFilesDir");
  });

  it("carries no signing key, and names what a build is missing", () => {
    expect(read("src-tauri/gen/android/app/build.gradle.kts")).not.toMatch(/signingConfig|storePassword/);
    const home = mkdtempSync(join(tmpdir(), "annex-android-"));
    const none = { PATH: home };
    expect(toolsIn(none, home).missing).toEqual([expect.stringContaining("SDK"), expect.stringContaining("NDK"), expect.stringContaining("aarch64-linux-android")]);
    const sdk = join(home, "Android", "Sdk");
    for (const part of ["platforms/android-36", "build-tools/36.0.0", "ndk/26.1.1", "ndk/27.2.1"]) mkdirSync(join(sdk, part), { recursive: true });
    expect(toolsIn(none, home)).toMatchObject({ ndk: join(sdk, "ndk", "27.2.1"), missing: [expect.stringContaining("aarch64-linux-android")] });
  });
});

describe("the iPhone project", () => {
  it("says why it uses the camera and the local network, and opens http to local addresses only", () => {
    expect(plist).toMatch(/NSCameraUsageDescription<\/key>\s*<string>.{20,}/);
    expect(plist).toMatch(/NSLocalNetworkUsageDescription<\/key>\s*<string>.{20,}/);
    expect(plist).toMatch(/NSAllowsLocalNetworking<\/key>\s*<true\/>/);
    expect(plist).not.toContain("NSAllowsArbitraryLoads");
  });

  it("keeps the token on this iPhone, readable only while it is unlocked", () => {
    expect(read("src-tauri/src/device/ios.rs")).toContain("AccessibleWhenUnlockedThisDeviceOnly");
  });

  it("is built in CI without a secret", () => {
    const workflow = read("../../.github/workflows/mobile.yml");
    expect(workflow).not.toContain("secrets.");
    expect(workflow).toContain("runs-on: macos-latest");
    for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });
});
