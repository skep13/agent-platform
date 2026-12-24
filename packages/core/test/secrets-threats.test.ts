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
    "a scheduled job with full access uses one unasked only when the owner named it for that job, and the question for the job lists them": [["secret-wiring", "asks for a secret of its project, also with full access, unless the owner named that secret for this job"], ["secret-wiring", "is set up with a question that lists its secrets, and says which it uses without asking"], ["secret-core", "the question for a job in a project names the secrets it would use"], ["secret-wiring", "takes only the owner's own answer on the phone (access: %s)"]],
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
  "a job's browser": {
    "a page that holds it shows it to nobody: not the model, the timeline, the log, a phone, a saved page or a picture": [["job-browser-secrets", "shows a stored value that a page holds by its name only: to the model, on the timeline, in the log, by phone and in a saved page"]],
    "a job that knows it from before cannot type it into a page without the owner seeing which secret it is": [["job-browser-secrets", "names the stored secret in the question when the job types its value, and types nothing after a no"]],
    "the browser cannot read the store, also when it started before the first secret": [["job-browser-secrets", "runs behind the shield, opens pages there, and leaves no process or folder"], ["job-browser-secrets", "is listed when it started before the first secret, and is closed at its next step once one is stored"]],
  },
  "a program that is handed it": {
    "only a program the owner listed gets it, and not one found in the job's own folder": [["secret-tools", "gives a program that is not listed no value at all"], ["secret-tools", "is not a program an agent can write, when it is listed and when it runs"], ["secret-core", "lists no program from %s"], ["secret-guards", "finds no program of its own in the job's folder"]],
    "a listed program that was overwritten, moved or swapped gets nothing, and the owner is told what changed": [["secret-tools", "gets nothing once it was overwritten in place, and the question is never asked"], ["secret-tools", "gets nothing when it was changed, moved or taken away while the question waited"], ["secret-tools", "is started from the file that was checked, so a swap after the check changes nothing"], ["secret-wiring", "say which listed program is no longer the one the owner listed, and how"]],
    "it is in the environment, never on a command line": [["secret-tools", "names the variable and never its value on the command line, with the folder only to read and no network"], ["secret-tools", "gets it in its environment, and what it prints is masked before it is shortened"]],
    "it cannot leave it in a file": [["secret-tools", "cannot leave it in a file"]],
    "shells, interpreters and script runners cannot be listed": [["secret-store", "does not take %s as a program"], ["secret-tools", "needs the owner's word, and is no program that runs others under a harmless name"]],
  },
  "what an agent's command leaves behind or finds": {
    "a command an agent starts, in any way, plants nothing in the home folder and reads no sign-in there": [["secret-breaks", "%s reads no sign-in and changes nothing in the home folder"], ["secret-breaks", "a chat or a job in the terminal, without the server, reads no sign-in either"], ["secret-breaks", "a chat's command changes no git folder, and makes none where there was none"]],
    "a command that runs unasked cannot answer the owner's questions for the owner": [["secret-core", "a command that runs unasked in the owner's chat gets no sign-in and no other core's key, plants nothing for the core's git, and the model never hears the value"]],
    "the core's git and other helpers run nothing from the home folder, the project or the environment, and cannot read the store": [["secret-breaks", "a filter that is already in the home folder does not run when the core calls git"], ["secret-breaks", "the other programs the core runs come from neither the home folder nor the project, and see neither the store nor a sign-in"], ["secret-breaks", "a helper is not taken from a system folder that leads home, nor chosen by a link in the home folder"]],
    "a program that already ran when the first secret was stored does not keep its view": [["secret-breaks", "a connector that already runs is started again behind the shield before its next use"], ["secret-breaks", "a browser that already runs is started again behind the shield before its next page"]],
    "a hidden folder cannot be uncovered, and a desktop's sockets cannot be reached": [["secret-breaks", "a covered folder inside the project can be neither read nor moved out from under its cover"], ["secret-breaks", "a command reaches no socket of the desktop, by file or by name"]],
    "a program that already ran when the first secret was stored, left-over ones included, is not forgotten: the owner stops it or lets it go on knowing that": [["running", "names a chat's command, saves nothing, and stops nothing, until the owner chooses"], ["running", "lets one go on that the owner named, and no other"], ["running", "knows training runs, other agents, connectors and the browser, and stops each"], ["running", "is found and stopped"]],
    "a sign-in the list has never heard of, or one in a moved folder, is hidden too": [["home-view", "shows none of the sign-ins (unattended: %s)"], ["home-view", "shows none where %s was moved, inside the home folder or outside it"], ["home-view", "follows links: a sign-in kept in a folder without a dot stays hidden, and a tool's folder kept elsewhere works"], ["home-view", "hides gh and gcloud when the settings folder is the home folder itself"], ["secret-guards", "a folder on the PATH that holds a sign-in stays hidden"]],
    "a command does not get at the core's own code, or at everything by taking the home folder as its project": [["secret-guards", "the whole home folder is no project (unattended: %s)"], ["secret-guards", "the core's own code is only to read for an unattended command"]],
    "the core's own helpers have no network to give a sign-in away, but for git's push and fetch": [["secret-guards", "gh has no network to hand its token out over"], ["secret-guards", "git has the network only to push and fetch, and is told to leave the system's settings alone"]],
    "nothing changes while no secret is stored": [["secret-breaks", "a chat's command, a run and git work as they did"], ["secret-wiring", "changes nothing until one is stored for it"]],
  },
  "where it is kept": {
    "the store holds no clear value, and only its account can read it": [["secret-store", "writes no clear value, for its own account only"]],
    "a store whose hosts were edited by hand does not open": [["secret-store", "does not open when %s was edited by hand"]],
    "no command, file tool or attached file can read the store or its key": [["secret-tools", "is off limits to every file tool, also when the job's folder holds it"], ["secret-tools", "cannot be read by a command of a chat that runs without the sandbox, git included"], ["secret-store", "cannot reach them through the core's own process"], ["secret-wiring", "cannot move the folder away, read a sign-in, or write one"], ["secret-wiring", "cannot read the store as a training run or a delegated program"]],
    "it is hidden wherever a program starts, a second core's store too, and when that cannot be told a secret counts as stored": [["known-stores", "in a folder without any configuration"], ["known-stores", "a second configuration does not hide the first one's store"], ["known-stores", "a store from before there was a list is put on it when its core starts"], ["known-stores", "a list that is not a folder"], ["known-stores", "does not uncover a real store: not without its marks, nor with a config.yaml that was changed later"], ["known-stores", "cannot open the store in annex-chat"], ["known-stores", "cannot open the store in annex-code"]],
    "while the list of stores cannot be read nothing an agent starts runs, and only the owner rebuilds it": [["known-stores", "stops every command of an agent, names the file and says what to do: %s"], ["known-stores", "stops every other way an agent starts a program"], ["known-stores", "still hides the stores it can name, and every usual place, from what the core runs itself"], ["known-stores", "is rebuilt by nobody but the owner"], ["known-stores", "is never half written: a full disk leaves the old entry whole, and nothing beside it"]],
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
