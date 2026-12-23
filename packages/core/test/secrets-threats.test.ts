import { describe, it } from "vitest";

describe("what a stored secret must survive", () => {
  describe("who may use it", () => {
    it.todo("a secret nobody was allowed to use is offered to no job");
    it.todo("a job or project the owner did not name cannot use it, even by asking for it by name");
    it.todo("a named token's chat or task, or one a named token touched, cannot use it unless the owner allowed that");
    it.todo("a named token that lost the project cannot use the project's secret");
    it.todo("a job limited to reading or to editing files cannot use it");
    it.todo("every use asks at the tier only the owner can answer, and a no sends nothing");
    it.todo("a secret removed while the question waits is not used");
    it.todo("only the owner can list, store or remove secrets, and nobody can read one back");
  });
  describe("where the value can go", () => {
    it.todo("a host, a port or a scheme the owner did not list gets no request at all");
    it.todo("a redirect is not followed, on the same host or to another");
    it.todo("a name that now answers with a private address gets no request");
    it.todo("the address that was checked is the one connected to");
    it.todo("a server without a valid certificate for the listed name gets no request");
    it.todo("the agent cannot choose, repeat or replace the header that carries it");
    it.todo("a request cannot ask for a slice of the answer, another host, or another method in a header");
  });
  describe("what comes back", () => {
    it.todo("a server that echoes it is masked in every form, in the body and in the headers");
    it.todo("an answer that is packed, partial or too long is refused, not passed on");
    it.todo("a program that prints it is masked before its output is shortened");
  });
  describe("a program that is handed it", () => {
    it.todo("only a program the owner listed gets it, and not one found in the job's own folder");
    it.todo("it is in the environment, never on a command line");
    it.todo("it cannot leave it in a file");
    it.todo("shells, interpreters and script runners cannot be listed");
  });
  describe("where it is kept", () => {
    it.todo("the store holds no clear value, and only its account can read it");
    it.todo("a store whose hosts were edited by hand does not open");
    it.todo("no command, file tool or attached file can read the store or its key");
    it.todo("nothing is stored on a machine without a sandbox");
    it.todo("the timeline, the action log, the saved chat and the task file name it and never hold it");
    it.todo("no model is sent it, local or cloud, even when the owner pastes it");
  });
});
