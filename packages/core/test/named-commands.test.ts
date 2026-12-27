import { describe, expect, it } from "vitest";
import { NamedCommands, namedCommands } from "../src/named-commands.js";

const ran = (command: string, ok = true) => ({ call: `run ${command}`, tool: "run_command", args: { command }, ok, output: "" });
const edited = { call: "edit", tool: "edit_file", args: { path: "a.py" }, ok: true, output: "" };

describe("commands the owner wrote out", () => {
  it("are found when they run something and were not forbidden", () => {
    expect(namedCommands("Fix it: `python3 app/server.py` should start it and `./check` should pass. Never run `npm run deploy`. Don't use `make all`. The field `total` and `rm -rf x` stay.\n```\nnode a.js\n```")).toEqual(["python3 app/server.py", "./check"]);
  });

  it("have to be run as written after the last change, and are asked for once", () => {
    const named = new NamedCommands("`python3 app/server.py` should start it", "/work/shop");
    expect(named.ask()).toBeNull();
    named.note(ran("python3 app/server.py", false));
    named.note(edited);
    named.note(ran("cd app && python3 server.py"));
    named.note(ran("sh -c 'cd app; python3 app/server.py'"));
    expect(named.ask()).toContain("`python3 app/server.py`");
    named.note(edited);
    expect(named.ask()).toBeNull();
  });

  it("count when they were, also as part of a longer line", () => {
    for (const command of ["python3 app/server.py", 'cd "/work/shop" && python3 app/server.py 2>&1 | head', "sh -c 'python3 app/server.py & sleep 1; curl -s x'"]) {
      const named = new NamedCommands("`python3 app/server.py` should start it", "/work/shop");
      named.note(edited);
      named.note(ran(command));
      expect(named.ask(), command).toBeNull();
    }
  });
});
