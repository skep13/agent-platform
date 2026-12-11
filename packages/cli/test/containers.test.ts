import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { renderEvent } from "../src/render.js";

const at = "2026-12-11T10:00:00.000Z";

describe("containers in the terminal client", () => {
  it("takes --container on annex code only", () => {
    expect(parseInvocation(["code", "fix it", "--container"], {}).command).toEqual({ name: "code", request: "fix it", container: true });
    expect(parseInvocation(["code", "fix it"], {}).command).toEqual({ name: "code", request: "fix it" });
    expect(() => parseInvocation(["start", "x", "--container"], {})).toThrow(/--container does not apply to annex start/);
  });

  it("says where a job's commands run", () => {
    expect(renderEvent({ type: "container", at, runtime: "podman", image: "node:22", network: false, cpus: 2, memory: "2g" })).toContain("Commands run in a podman container of node:22 (network off, 2 CPUs, 2g memory)");
    expect(renderEvent({ type: "container", at, runtime: null, image: "node:22", network: false, cpus: 2, memory: "2g", notice: "No Docker or Podman was found." })).toContain("No Docker or Podman was found.");
  });
});
