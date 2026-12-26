import { describe, expect, it } from "vitest";
import { plainArg, toolLook } from "../src/tool-look.js";

describe("tool steps", () => {
  it("shows the path or command instead of the raw input", () => {
    expect(toolLook("read_file", '{"path":"src/queue.ts"}').done).toBe("Read src/queue.ts");
    expect(toolLook("run_command", '{"timeout":5,"command":"npm test"}').done).toBe("Ran npm test");
    expect(toolLook("web_fetch", '{"url":"https://example.com/a"}').done).toBe("Read example.com");
  });
  it("tells a search of old chats, opening one, and the second look apart", () => {
    expect(toolLook("search_chats", "printer").done).toBe('Searched earlier chats for "printer"');
    expect(toolLook("search_chats", "mjk2f9a1#12").done).toBe("Opened an earlier chat");
    expect(toolLook("search_chats", "").done).toBe("Looked at the latest chats");
    expect(toolLook("second", "look: read_file src/a.ts").done).toBe("Second look: Read src/a.ts");
  });
  it("leaves plain text alone and copes with input that was cut short", () => {
    expect(plainArg("src/a.ts")).toBe("src/a.ts");
    expect(plainArg('{"path":"src/a.ts","content":"one tw')).toBe("src/a.ts");
    expect(plainArg('{"query":"say \\"hi')).toBe('say "hi');
    expect(plainArg('{"count":3}')).toBe("");
    expect(toolLook("list_files", "{}").done).toBe("Looked in the folder");
  });
});
