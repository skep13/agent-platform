import { inflateRawSync } from "node:zlib";

const END_OF_DIRECTORY = 0x06054b50;
const END_LENGTH = 22;
const ENTRY_LENGTH = 46;
const HEADER_LENGTH = 30;
const STORED = 0;

function* partsOf(apk) {
  const end = apk.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + END_LENGTH > apk.length || apk.readUInt32LE(end) !== END_OF_DIRECTORY) throw new Error("This file is not an APK.");
  let at = apk.readUInt32LE(end + 16);
  for (let left = apk.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = apk.readUInt16LE(at + 28);
    const header = apk.readUInt32LE(at + 42);
    const from = header + HEADER_LENGTH + apk.readUInt16LE(header + 26) + apk.readUInt16LE(header + 28);
    const packed = apk.subarray(from, from + apk.readUInt32LE(at + 20));
    yield { name: apk.toString("utf8", at + ENTRY_LENGTH, at + ENTRY_LENGTH + nameLength), content: apk.readUInt16LE(at + 10) === STORED ? packed : inflateRawSync(packed) };
    at += ENTRY_LENGTH + nameLength + apk.readUInt16LE(at + 30) + apk.readUInt16LE(at + 32);
  }
}

function timesIn(content, wanted) {
  let times = 0;
  for (let at = content.indexOf(wanted); at >= 0; at = content.indexOf(wanted, at + wanted.length)) times++;
  return times;
}

function spellingsOf(folder) {
  const spelled = new Set([`${folder}/`, `${folder}\\`, `${folder.replaceAll("\\", "/")}/`]);
  return [...spelled].flatMap((text) => [Buffer.from(text, "utf8"), Buffer.from(text, "utf16le")]);
}

export function foldersNamedIn(apk, folders) {
  return [...partsOf(apk)].flatMap(({ name, content }) =>
    folders.flatMap((folder) => {
      const times = spellingsOf(folder).reduce((sum, spelling) => sum + timesIn(content, spelling), 0);
      return times > 0 ? [{ name, folder, times }] : [];
    }),
  );
}
