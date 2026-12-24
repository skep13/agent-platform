import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { check, namedFolders, rustSettings } from "../scripts/android.mjs";
import { foldersNamedIn } from "../scripts/apk.mjs";

const HOME = "/home/somebody";

function zipOf(entries: Record<string, Buffer>): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  Object.entries(entries).forEach(([name, content], index) => {
    const isPacked = index % 2 === 0;
    const data = isPacked ? deflateRawSync(content) : content;
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(isPacked ? 8 : 0, 4);
    shared.writeUInt32LE(crc32(content), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(content.length, 18);
    shared.writeUInt16LE(name.length, 22);
    const file = Buffer.concat([Buffer.from("PK\x03\x04"), shared, Buffer.from(name), data]);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    directory.push(Buffer.concat([Buffer.from("PK\x01\x02"), Buffer.alloc(2), shared, place, Buffer.from(name)]));
    files.push(file);
    at += file.length;
  });
  const end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 6);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...files, ...directory, Buffer.from("PK\x05\x06"), end]);
}

const library = (path: string) => Buffer.concat([Buffer.alloc(5000), Buffer.from(`${path}\0`), Buffer.alloc(300)]);

afterEach(() => vi.restoreAllMocks());

describe("the folders of the computer that builds the app", () => {
  it("are found in a packed library, a stored file and a text with wide letters", () => {
    const apk = zipOf({
      "lib/arm64-v8a/libannex_phone.so": library(`${HOME}/.cargo/registry/src/a.rs`),
      "resources.arsc": library(`${HOME}/project/b`),
      "AndroidManifest.xml": Buffer.from(`${HOME}/c`, "utf16le"),
      "classes.dex": library("/home/other/d and /home/somebody-else/e"),
    });
    expect(foldersNamedIn(apk, [HOME]).map(({ name, times }) => [name, times])).toEqual([["lib/arm64-v8a/libannex_phone.so", 1], ["resources.arsc", 1], ["AndroidManifest.xml", 1]]);
    expect(foldersNamedIn(zipOf({ a: Buffer.from("C:/Users/me/x C:\\Users\\me\\y") }), ["C:\\Users\\me"])[0]!.times).toBe(2);
    expect(() => foldersNamedIn(Buffer.from("not an APK"), [HOME])).toThrow("not an APK");
  });

  it("fail the build, and a clean APK does not", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const folder = mkdtempSync(join(tmpdir(), "annex-apk-"));
    const [bad, good] = [join(folder, "bad.apk"), join(folder, "good.apk")];
    writeFileSync(bad, zipOf({ "lib.so": library(`${HOME}/x.rs`) }));
    writeFileSync(good, zipOf({ "lib.so": library("/cargo/x.rs") }));
    expect(check(good, [[HOME, "/home"]])).toBe(0);
    expect(said).not.toHaveBeenCalled();
    expect(check(bad, [[HOME, "/home"]])).toBe(1);
    expect(said.mock.calls[0]![0]).toContain("lib.so");
  });

  it("get other names in Rust, the folders inside the home folder last, as the last match wins", () => {
    const folders = namedFolders({ CARGO_HOME: "/opt/cargo", RUSTUP_HOME: "/opt/rustup" });
    const names = folders.map(([, name]) => name);
    expect(folders.map(([folder]) => folder)).toEqual(expect.arrayContaining([homedir(), userInfo().homedir]));
    expect(names.slice(-3)).toEqual(["/annex", "/rustup", "/cargo"]);
    expect(names.slice(0, -3).every((name) => name === "/home")).toBe(true);
    expect(namedFolders({ CARGO_HOME: "/opt/cargo/", RUSTUP_HOME: "/opt/rustup//" }).slice(-2)).toEqual([["/opt/rustup", "/rustup"], ["/opt/cargo", "/cargo"]]);
    expect(namedFolders({}, ["/"]).some(([folder]) => folder === "/")).toBe(false);
    const settings = rustSettings([["C:\\Users\\me", "/home"], [HOME, "/home"]]);
    expect(settings.split("\n")[0]).toBe(`[target.'cfg(target_os = "android")']`);
    expect(JSON.parse(settings.split("rustflags = ")[1]!)).toEqual(["--remap-path-prefix", "C:\\Users\\me=/home", "--remap-path-prefix", `${HOME}=/home`]);
  });
});
