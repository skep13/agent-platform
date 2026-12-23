import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HELD_BY: Record<string, Record<string, [file: string, test: string][]>> = {
  "who may use it": {
    "a secret nobody was allowed to use is offered to no job": [["secret-tools", "nobody, until the owner names a project or a job"], ["secret-wiring", "changes nothing until one is stored for it"]],
    "a job or project the owner did not name cannot use it, even by asking for it by name": [["secret-tools", "the project and the jobs the owner named, and no others"], ["secret-tools", "not a job that asks for another's secret by name"], ["secret-wiring", "may when the owner named the job, and not when it only reads"]],
    "a named token's chat or task, or one a named token touched, cannot use it unless the owner allowed that": [["secret-wiring", "does not offer it once a named token wrote in the chat, unless the owner allowed tokens"], ["secret-wiring", "is not offered it when a named token started it or wrote to it, or in another project"]],
    "a named token that lost the project cannot use the project's secret": [["secret-wiring", "loses it when its token loses the project"]],
    "a job limited to reading or to editing files cannot use it": [["secret-wiring", "is not offered it when it is limited to %s"]],
    "every use asks at the tier only the owner can answer, and a no sends nothing": [["secret-tools", "sends nothing after a no, or when nobody can be asked"], ["secret-wiring", "asks the owner each time, names the use on the timeline, and holds the value nowhere"], ["secret-wiring", "asks the owner when its access is ask, and gets no when nobody answers"]],
    "a secret removed while the question waits is not used": [["secret-tools", "does not use a secret %s while the question waited"], ["secret-tools", "does not use it when the right went away while the question waited"]],
    "only the owner can list, store or remove secrets, and nobody can read one back": [["secret-wiring", "answer the owner only"], ["secret-wiring", "store, list and remove, and never give a value back"], ["secret-wiring", "store and offer nothing where anyone on the computer counts as the owner"]],
  },
  "where the value can go": {
    "a host, a port or a scheme the owner did not list gets no request at all": [["secret-proxy", "sends nothing to %s"], ["secret-proxy", "turns plain http on its socket into https to the listed host only"]],
    "a redirect is not followed, on the same host or to another": [["secret-proxy", "does not follow a redirect, to the same host or another"]],
    "a name that now answers with a private address gets no request": [["secret-proxy", "sends nothing when the name answers with a private address, even beside a public one"]],
    "the address that was checked is the one connected to": [["secret-proxy", "looks the name up once and connects to the address it checked"]],
    "a server without a valid certificate for the listed name gets no request": [["secret-proxy", "sends nothing to a server without a trusted certificate for that name"]],
    "the agent cannot choose, repeat or replace the header that carries it": [["secret-proxy", "does not let the agent write the header %s"], ["secret-proxy", "does not let a header's text start another header"]],
    "a request cannot ask for a slice of the answer, another host, or another method in a header": [["secret-proxy", "does not let the agent write the header %s"], ["secret-proxy", "ignores another Host and refuses methods that echo or tunnel"]],
  },
  "what comes back": {
    "a server that echoes it is masked in every form, in the body and in the headers": [["secret-proxy", "masks a server that sends the value back, in the body and the headers"], ["secret-tools", "masks an answer that sends the value back"]],
    "an answer that is packed, partial or too long is refused, not passed on": [["secret-proxy", "refuses an answer that is %s"]],
    "a program that prints it is masked before its output is shortened": [["secret-tools", "gets it in its environment, and what it prints is masked before it is shortened"], ["secret-tools", "shows nothing when it prints more than is kept"]],
  },
  "a program that is handed it": {
    "only a program the owner listed gets it, and not one found in the job's own folder": [["secret-tools", "gives a program that is not listed no value at all"], ["secret-tools", "is not a program from the job's own folder"]],
    "it is in the environment, never on a command line": [["secret-tools", "names the variable and never its value on the command line, with the folder only to read and no network"], ["secret-tools", "gets it in its environment, and what it prints is masked before it is shortened"]],
    "it cannot leave it in a file": [["secret-tools", "cannot leave it in a file"]],
    "shells, interpreters and script runners cannot be listed": [["secret-store", "does not take %s as a program"]],
  },
  "where it is kept": {
    "the store holds no clear value, and only its account can read it": [["secret-store", "writes no clear value, for its own account only"]],
    "a store whose hosts were edited by hand does not open": [["secret-store", "does not open when %s was edited by hand"]],
    "no command, file tool or attached file can read the store or its key": [["secret-tools", "is off limits to every file tool, also when the job's folder holds it"], ["secret-tools", "cannot be read by a command of a chat that runs without the sandbox, git included"], ["secret-store", "cannot reach them through the core's own process"], ["secret-wiring", "cannot move the folder away, read a sign-in, or write one"], ["secret-wiring", "cannot read the store as a training run or a delegated program"]],
    "nothing is stored on a machine without a sandbox, and no command runs there while something is": [["secret-store", "stores nothing and opens nothing without a sandbox"], ["secret-shield", "refuses every command that would run without it"]],
    "the timeline, the action log, the saved chat and the task file name it and never hold it": [["secret-wiring", "asks the owner each time, names the use on the timeline, and holds the value nowhere"], ["secret-wiring", "names the use on the timeline and in the action log, and holds the value nowhere"]],
    "no model is sent it, local or cloud, even when the owner pastes it": [["secret-wiring", "asks the owner each time, names the use on the timeline, and holds the value nowhere"], ["secret-wiring", "masks what a file it is given holds, for the model and for the owner's view of the changes"]],
  },
};

const textOf = (file: string): string => readFileSync(new URL(`./${file}.test.ts`, import.meta.url), "utf8");

describe.each(Object.entries(HELD_BY))("what a stored secret must survive: %s", (_group, threats) => {
  it.each(Object.entries(threats))("%s", (_threat, tests) => {
    for (const [file, name] of tests) expect(textOf(file), `${file}: ${name}`).toContain(`"${name}"`);
  });
});
