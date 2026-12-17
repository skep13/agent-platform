import { describe, expect, it } from "vitest";
import { base64Of, uploadBodies, uploadUrl } from "../src/api";

describe("uploads from the task form", () => {
  it("encodes a file larger than one chunk exactly as Node does", () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) % 256);
    expect(base64Of(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("turns picked files into named base64 bodies", async () => {
    const files = [new File(["# Notes"], "notes.md"), new File([Uint8Array.from([0x89, 0x50])], "shot.png")];
    expect(await uploadBodies(files)).toEqual([{ name: "notes.md", data: "IyBOb3Rlcw==" }, { name: "shot.png", data: "iVA=" }]);
  });

  it("escapes ids in the download address", () => {
    expect(uploadUrl("a/b", "c?d")).toBe("/api/tasks/a%2Fb/uploads/c%3Fd");
  });
});
